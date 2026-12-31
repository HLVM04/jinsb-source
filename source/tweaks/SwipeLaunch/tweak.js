// SwipeLaunch for jinsb: swipe up on an icon to open a second app. In edit mode,
// tap an icon to choose its app.
//
// A script cannot define classes or pass blocks, so this is not the compiled
// tweak: the gesture's action is a hooked method of the icon view, and Core
// Animation runs the springs. Every message is a call into SpringBoard, so
// nothing here runs per frame except following the finger.

const REVEAL = 32;                // points of finger travel to the second app
const LIFT = 0.8, OVERPULL = 30;  // icon lift per point, and the most beyond REVEAL
const START_SCALE = 0.8, TRACKED_SCALE = 0.93;
const SETTLE = [0.42, 0.78], ARM = [0.3, 0.72], EXIT = [0.3, 1];  // response, damping ratio
const TY = "sublayerTransform.translation.y", SCALE = "sublayerTransform.scale";
const PREFIX = "SwipeLaunch-", NAME = PREFIX + Date.now(), TAP = NAME + "-tap";  // recognizers of this run
// The recognizers' action. UIView's own is an empty method, so a recognizer
// that outlives jinsb does nothing.
const ACTION = "updateUserActivityState:";
// A plain pan recognizer of a class of its own, which SpringBoard hardly uses (for
// the Dynamic Island): see the canBePrevented hook.
const PAN = "SBSystemApertureResizeGestureRecognizer";

let on = true, pairs = {}, live = null, recognizers = [], launchHooked = false;
let editing = false, editTimer = 0, taps = [], badges = {};
const haptic = cls("UIImpactFeedbackGenerator").alloc().call("initWithStyle:", 0);
const YES = cls("NSData").alloc().call("initWithBase64EncodedString:options:", "AQ==", 0);  // one byte: 1

const clamp = x => Math.min(1, Math.max(0, x));

// ---- choices

// Kept where the jailbreak tweak keeps them: icon -> app, by bundle identifier.
const store = cls("NSUserDefaults").alloc().call("initWithSuiteName:", "dk.hlvm.swipelaunch");

function choose(bundle, second) {
  if (second) pairs[bundle] = second; else delete pairs[bundle];
  store.call("setObject:forKey:", pairs, "Assignments");
  log(bundle, "opens", second || "nothing");
}

function loadChoices() {
  const stored = store.call("dictionaryForKey:", "Assignments") || {};
  if (!store.call("boolForKey:", "ChosenOnHomeScreen")) {
    // Before 0.6 they were typed in the settings, and Notes opened Contacts.
    const typed = typedPairs(pref("pairs") || "com.apple.mobilenotes = com.apple.MobileAddressBook");
    for (const a in typed) if (!(a in stored)) stored[a] = typed[a];
    store.call("setBool:forKey:", true, "ChosenOnHomeScreen");
    store.call("setObject:forKey:", stored, "Assignments");
  }
  pairs = {};
  for (const a in stored) if (stored[a]) { pairs[a] = stored[a]; log(a, "opens", pairs[a]); }
}

function typedPairs(text) {
  const wanted = String(text).split(/[,;\n]/)
    .map(p => p.split(/=|>|→/).map(s => s.trim())).filter(p => p.length === 2 && p[0] && p[1]);
  const ids = {}, out = {};
  if (wanted.some(p => p.some(s => !s.includes(".")))) {
    for (const icon of homeIcons()) { const app = appOf(icon); if (app) ids[app.name.toLowerCase()] = app.id; }
  }
  for (const pair of wanted) {
    const [a, b] = pair.map(s => ids[s.toLowerCase()] || (s.includes(".") ? s : null));
    if (a && b) out[a] = b;
  }
  return out;
}

// ---- icons

function iconManager() { return cls("SBIconController").sharedInstance().iconManager(); }
function homeIcons() { return iconManager().iconModel().visibleLeafIcons().allObjects(); }
function appOf(icon) {
  if (!icon.isApplicationIcon()) return null;
  const id = icon.applicationBundleID(), name = icon.displayName();
  return id && name ? { id, name: name.trim() } : null;
}

// Home Screen icon views are delegated to their icon manager.
function modelFor(view) {
  try { const model = view.delegate().iconModel(); if (model) return model; } catch (e) {}
  return iconManager().iconModel();
}

function bundleOf(view) {
  const icon = view.icon();
  return icon && icon.isApplicationIcon() ? icon.applicationBundleID() : null;
}

// Not the App Library or Spotlight, which scroll vertically.
function swipeable(view) {
  return /^SBIconLocation(Root|Dock|FloatingDock|Folder)/.test(view.location() || "");
}

// Whether the view has this recognizer. Those of an earlier run are taken off.
function has(view, wanted) {
  let found = false;
  for (const g of view.gestureRecognizers() || []) {
    const name = g.name();
    if (name === wanted) found = true;
    else if (name && name.startsWith(PREFIX) && !name.startsWith(NAME)) view.call("removeGestureRecognizer:", g);
  }
  return found;
}

function attach(view) {
  if (!on) return;
  const bundle = bundleOf(view);
  if (!bundle || !pairs[bundle] || !swipeable(view) || has(view, NAME)) return;
  const pan = (cls(PAN) || cls("UIPanGestureRecognizer")).alloc().call("initWithTarget:action:", view, ACTION);
  pan.call("setName:", NAME);
  pan.call("setMaximumNumberOfTouches:", 1);
  whenGone(pan, "setEnabled:", 0);       // see revive()
  view.call("addGestureRecognizer:", pan);
  recognizers.push(pan);
  // Paging waits the brief moment it takes the swipe to turn out horizontal.
  const scrollView = cls("UIScrollView");
  for (let v = view.superview(); v; v = v.superview()) {
    if (v.call("isKindOfClass:", scrollView)) v.panGestureRecognizer().call("requireGestureRecognizerToFail:", pan);
  }
}

function attachAll() {
  for (const view of views("SBIconView")) attach(view);
  log("ready on", recognizers.length, "icon(s)");
}

// SpringBoard also sends the whenGone messages when jinsb only pauses for some
// seconds (locking the phone, switching apps). jinsb puts its hooks back after
// that, but not this, so the recognizers would stay off for good.
function revive() {
  if (!on || live) return;
  let count = 0;
  for (const g of editing ? recognizers.concat(taps) : recognizers) if (!g.isEnabled()) { g.call("setEnabled:", true); count++; }
  if (count) log("swiping is back on");
}

// ---- animation

// Springs `key` from one value to another. The caller sets the layer's own value.
function spring(layer, key, from, to, [response, damping]) {
  const a = cls("CASpringAnimation").call("animationWithKeyPath:", key);
  a.call("setStiffness:", (2 * Math.PI / response) ** 2);
  a.call("setDamping:", 4 * Math.PI * damping / response);
  a.call("setFromValue:", from);
  a.call("setToValue:", to);
  a.call("setDuration:", a.settlingDuration());
  layer.call("addAnimation:forKey:", a, "SwipeLaunch." + key);
}
function move(layer, key, from, to, parameters) {
  spring(layer, key, from, to, parameters);
  layer.call("setValue:forKeyPath:", to, key);
}
function fade(view, layer, from, to) {
  spring(layer, "opacity", from, to, ARM);
  view.call("setAlpha:", to);
}
function fadeLabel(view, from, to) {
  const label = view.labelView();
  if (label) spring(label.layer(), "opacity", from, to, ARM);
  view.call("setIconLabelAlpha:", to);
}

// ---- edit mode

// One sweep for all icons, once SpringBoard is done telling each of them. A single
// icon can also be told on its own, as while it is dragged: the manager knows.
function editingChanged() {
  const turn = ++editTimer;
  after(0.15, () => {
    if (turn !== editTimer || !on) return;
    const state = !!iconManager().isEditing();
    if (state === editing) return;
    editing = state;
    for (const g of taps) g.call("setEnabled:", editing);
    if (!editing) { removeBadges(); return; }
    for (const view of views("SBIconView")) prepareForEditing(view);
    loadApps();
  });
}

function prepareForEditing(view) {
  const bundle = bundleOf(view);
  if (!bundle || !swipeable(view)) return;
  if (!has(view, TAP)) {
    const tap = cls("UITapGestureRecognizer").alloc().call("initWithTarget:action:", view, ACTION);
    tap.call("setName:", TAP);
    // A longer press is the start of a drag, which waits for this to fail.
    tap.call("setMaximumTapDuration:", 0.3);
    whenGone(tap, "setEnabled:", 0);
    view.call("addGestureRecognizer:", tap);
    taps.push(tap);
  }
  badge(view, bundle);
}

function removeBadges() {
  for (const b in badges) badges[b].removeFromSuperview();
  badges = {};
}

function iconImage(bundle) {
  return cls("UIImage").call("_applicationIconImageForBundleIdentifier:format:scale:", bundle, 2, device.scale);
}

// The second app's icon, small, on the corner of the icon.
function badge(view, bundle) {
  if (badges[bundle]) { badges[bundle].removeFromSuperview(); delete badges[bundle]; }
  const second = pairs[bundle], image = view.iconImageView();
  if (!second || !image || !image.superview()) return;
  const [x, y, w, h] = image.frame(), size = Math.round(w * 0.42);
  const b = cls("UIImageView").alloc().call("initWithImage:", iconImage(second));
  b.call("setFrame:", [x + w - size * 0.75, y + h - size * 0.75, size, size]);
  b.call("setClipsToBounds:", true);
  b.layer().call("setCornerRadius:", size * 0.24);
  b.layer().call("setBorderWidth:", 1.5);
  b.layer().call("setBorderColor:", cls("UIColor").whiteColor().CGColor());
  image.superview().call("addSubview:", b);
  spring(b.layer(), "transform.scale", 0.01, 1, ARM);
  badges[bundle] = b;
}

// ---- choosing an app

// A script cannot define a class for the list, so it borrows one: a list UIKit has
// for debugging and does not use. Its methods are hooked below.
const LIST = "UIDebuggingIvarViewController";
let picker = null, apps = [], shown = [], images = {}, loading = false;

const plain = s => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

// All apps by name. A few at a time, so that SpringBoard gets its turn in between.
function loadApps() {
  if (loading) return;
  loading = true;
  const icons = homeIcons(), found = {};
  const next = i => {
    for (const icon of icons.slice(i, i + 10)) { const app = appOf(icon); if (app) found[app.id] = app; }
    if (i + 10 < icons.length) { after(0, () => next(i + 10)); return; }
    loading = false;
    apps = Object.values(found).sort((a, b) => plain(a.name) < plain(b.name) ? -1 : 1);
    if (picker && picker.open) filterApps();
  };
  next(0);
}

function filterApps() {
  const query = plain(picker.search.text() || "").trim();
  // Above the list: the app it opens now, and none.
  const current = apps.find(a => a.id === picker.current);
  picker.top = current && !query ? [current, null] : [null];
  shown = apps.filter(a => a.id !== picker.bundle && !picker.top.includes(a) && (!query || plain(a.name).includes(query)));
  picker.table.reloadData();
}

// Made once and used again.
function makePicker() {
  const list = cls(LIST).alloc().call("initWithStyle:", 2);
  const nav = cls("UINavigationController").alloc().call("initWithRootViewController:", list);
  const table = list.tableView(), item = list.navigationItem();
  table.call("registerClass:forCellReuseIdentifier:", cls("UITableViewCell"), "App");
  const cancel = cls("UIBarButtonItem").alloc().call("initWithBarButtonSystemItem:target:action:", 1, list, ACTION);
  item.call("setLeftBarButtonItem:", cancel);
  const controller = cls("UISearchController").alloc().call("initWithSearchResultsController:", null);
  controller.call("setObscuresBackgroundDuringPresentation:", false);
  const search = controller.searchBar().searchTextField();
  search.call("setPlaceholder:", "Search Apps");
  search.call("addTarget:action:forControlEvents:", list, ACTION, 1 << 17);   // editing changed
  item.call("setSearchController:", controller);
  item.call("setHidesSearchBarWhenScrolling:", false);
  list.call("setDefinesPresentationContext:", true);
  // Without jinsb nobody answers for the list: SpringBoard empties and closes it.
  whenGone(table, "setDataSource:", 0);
  whenGone(table, "setDelegate:", 0);
  whenGone(nav, "dismissViewControllerAnimated:completion:", 1);
  return { list, nav, table, item, controller, search, open: false };
}

function showPicker(view) {
  const manager = iconManager();
  if (!picker) picker = makePicker();
  if (picker.open && picker.nav.presentingViewController()) return;
  let presenter = manager.viewControllerForPresentingViewControllers() || view.window().rootViewController();
  for (let p; (p = presenter.presentedViewController()); ) presenter = p;
  Object.assign(picker, { view, bundle: bundleOf(view), open: true });
  picker.current = pairs[picker.bundle];
  picker.item.call("setTitle:", "Swipe Up on " + view.icon().displayName());
  picker.search.call("setText:", "");
  picker.table.call("setDataSource:", picker.list);
  picker.table.call("setDelegate:", picker.list);
  filterApps();
  picker.table.call("setContentOffset:", [0, -picker.table.adjustedContentInset()[0]]);
  if (!apps.length) loadApps();
  picker.nav.call("setModalPresentationStyle:", 1);
  const sheet = picker.nav.sheetPresentationController(), detent = cls("UISheetPresentationControllerDetent");
  sheet.call("setDetents:", [detent.mediumDetent(), detent.largeDetent()]);
  sheet.call("setPrefersGrabberVisible:", true);
  presenter.call("presentViewController:animated:completion:", picker.nav, true, null);
}

function closePicker() {
  const presenter = picker.nav.presentingViewController();
  if (presenter) presenter.call("dismissViewControllerAnimated:completion:", true, null);
}

// However it was closed. SpringBoard leaves edit mode with the sheet: go back to it.
function pickerClosed() {
  picker.open = false;
  if (picker.controller.isActive()) picker.controller.call("setActive:", false);
  const manager = iconManager();
  if (on && !manager.isEditing()) manager.call("setEditing:", true);
  attach(picker.view);
  if (editing) badge(picker.view, picker.bundle);
}

function fillCell(cell, app) {
  const content = cls("UIListContentConfiguration").cellConfiguration(), props = content.imageProperties();
  content.call("setText:", app ? app.name : "Nothing");
  if (app) content.call("setImage:", images[app.id] || (images[app.id] = iconImage(app.id)));
  else {
    content.call("setImage:", cls("UIImage").call("systemImageNamed:", "nosign"));
    props.call("setTintColor:", cls("UIColor").secondaryLabelColor());
  }
  props.call("setMaximumSize:", [32, 32]);
  props.call("setReservedLayoutSize:", [32, 32]);
  cell.call("setContentConfiguration:", content);
  cell.call("setAccessoryType:", pairs[picker.bundle] === (app ? app.id : undefined) ? 3 : 0);
}

const rowsOf = section => section === 0 ? picker.top : shown;
const ours = () => !!picker && picker.open;     // the class has no other use
hook(LIST, "numberOfSectionsInTableView:", (self, orig) => ours() ? 2 : orig());
hook(LIST, "tableView:numberOfRowsInSection:", (self, orig, table, section) => ours() ? (rowsOf(section).length) : orig());
hook(LIST, "tableView:titleForHeaderInSection:", (self, orig) => ours() ? null : orig());
hook(LIST, "tableView:cellForRowAtIndexPath:", (self, orig, table, path) => {
  if (!ours()) return orig();
  const cell = table.call("dequeueReusableCellWithIdentifier:forIndexPath:", "App", path);
  try { fillCell(cell, rowsOf(path.section())[path.row()]); } catch (e) { log("cell:", String(e)); }
  return cell;
});
hook(LIST, "tableView:didSelectRowAtIndexPath:", (self, orig, table, path) => {
  if (!ours()) { orig(); return; }
  const app = rowsOf(path.section())[path.row()];
  choose(picker.bundle, app ? app.id : null);
  haptic.impactOccurred();
  table.reloadData();
  after(0, closePicker);
});
hook(LIST, ACTION, (self, orig, sender) => {
  if (!ours() || !sender) { orig(); return; }
  if (sender.call("isKindOfClass:", cls("UITextField"))) filterApps(); else after(0, closePicker);
});
hook(LIST, "viewDidDisappear:", (self, orig) => { orig(); if (ours()) after(0.05, pickerClosed); });

// ---- one swipe

function begin(view) {
  if (live) end(live);
  const second = pairs[bundleOf(view)];
  const image = view.imageContainerView() || view.iconImageView();
  const s = {
    view, second, image, layer: image.layer(), alpha: image.alpha(), label: view.iconLabelAlpha(),
    z: view.layer().zPosition(), lift: 0, scale: START_SCALE, revealAlpha: 0, armed: false, launching: false, reveal: null,
  };
  live = s;
  view.layer().call("setZPosition:", Math.max(s.z, 1));   // over the icons above it
  const icon = modelFor(view).call("applicationIconForBundleIdentifier:", second);
  if (!icon) { log(second, "is not on the Home Screen"); return; }

  // The second app's icon, laid out exactly like the one it sits under.
  const r = cls("SBIconView").alloc().call("initWithConfigurationOptions:listLayoutProvider:", view.configurationOptions(), view.listLayoutProvider());
  r.call("setUserInteractionEnabled:", false);
  r.call("setLocation:", view.location());
  r.call("setIconImageCache:", view.iconImageCache());
  r.call("setLegibilitySettings:", view.legibilitySettings());
  r.call("setLabelHidden:", view.isLabelHidden());
  r.call("setAllowsLabelArea:", view.allowsLabelArea());
  r.call("setIconImageInfo:", view.iconImageInfo());
  r.call("setIcon:", icon);
  r.call("setFrame:", view.bounds());
  s.reveal = r;
  s.revealImage = r.imageContainerView() || r.iconImageView();
  s.revealLayer = s.revealImage.layer();
  s.revealImage.call("setAlpha:", 0);
  r.call("setIconLabelAlpha:", 0);
  s.revealLayer.call("setValue:forKeyPath:", START_SCALE, SCALE);
  view.call("insertSubview:atIndex:", r, 0);
  haptic.prepare();
}

// Ends the press the swipe grew out of, so that it neither opens the icon's menu
// nor the icon's own app.
function cancelPress(view) {
  for (const g of view.gestureRecognizers()) {
    if (g.name() === NAME || g.state() === 0 && !String(g).startsWith("<SBIconTap")) continue;
    g.call("setEnabled:", false);
    g.call("setEnabled:", true);
  }
}

function track(s, distance) {
  const over = Math.max(0, distance - REVEAL), progress = clamp(distance / REVEAL);
  s.lift = Math.min(distance, REVEAL) * LIFT + (1 - 1 / (over * LIFT / OVERPULL + 1)) * OVERPULL;
  s.layer.call("setValue:forKeyPath:", -s.lift, TY);
  if (!s.reveal) return;
  const armed = distance >= REVEAL;
  if (armed !== s.armed) { arm(s, armed); if (armed) haptic.impactOccurred(); }
  const scale = armed ? 1 : START_SCALE + (TRACKED_SCALE - START_SCALE) * progress;
  if (scale !== s.scale) s.revealLayer.call("setValue:forKeyPath:", s.scale = scale, SCALE);
  const alpha = clamp(progress * 3);
  if (alpha !== s.revealAlpha) s.revealImage.call("setAlpha:", s.revealAlpha = alpha);
}

// Past the threshold the second icon springs into place and takes over the label.
function arm(s, armed) {
  s.armed = armed;
  spring(s.revealLayer, SCALE, armed ? s.scale : 1, armed ? 1 : TRACKED_SCALE, ARM);
  fade(s.image, s.layer, armed ? s.alpha : 0, armed ? 0 : s.alpha);
  fadeLabel(s.view, armed ? s.label : 0, armed ? 0 : s.label);
  fadeLabel(s.reveal, armed ? 0 : 1, armed ? 1 : 0);
}

function settle(s) {
  if (s.armed) arm(s, false);
  move(s.layer, TY, -s.lift, 0, SETTLE);
  if (s.reveal) {
    move(s.revealLayer, SCALE, s.scale, START_SCALE, SETTLE);
    fade(s.revealImage, s.revealLayer, s.revealAlpha, 0);
  }
  after(0.6, () => end(s));
}

function launch(s) {
  if (!s.armed) {
    arm(s, true);
    s.revealLayer.call("setValue:forKeyPath:", 1, SCALE);
    s.revealImage.call("setAlpha:", 1);
  }
  s.launching = true;
  move(s.layer, TY, -s.lift, -s.lift - 24, EXIT);
  log("opening", s.second);
  // SpringBoard is waiting for the gesture's action; let it finish first.
  after(0, () => cls("UIApplication").sharedApplication().call("launchApplicationWithIdentifier:suspended:", s.second, false));
  after(1.2, () => end(s));       // the app covers the Home Screen by then
}

// Puts the icon back as it was.
function end(s) {
  if (s.ended) return;
  s.ended = true;
  if (live === s) live = null;
  for (const key of [TY, "opacity"]) s.layer.call("removeAnimationForKey:", "SwipeLaunch." + key);
  s.layer.call("setValue:forKeyPath:", 0, TY);
  s.image.call("setAlpha:", s.alpha);
  s.view.call("setIconLabelAlpha:", s.label);
  s.view.layer().call("setZPosition:", s.z);
  if (s.reveal) s.reveal.removeFromSuperview();
}

// ---- hooks

hook("SBIconView", "didMoveToWindow", (self, orig) => {
  orig();
  // Later: the icon may not be set yet, and the layout does not have to wait.
  if (on) after(0.2, () => { if (self.window()) { attach(self); if (editing) prepareForEditing(self); } });
});

hook("SBIconView", "setEditing:animated:", (self, orig, state) => {
  orig();
  if (state !== editing) editingChanged();
});

// In edit mode the drag starts almost at touch down and would cancel the tap.
hook("SBIconView", "_dragInteraction:competingGestureRecognizerShouldDelayLift:", (self, orig, interaction, g) => {
  return (editing && g && g.name() === TAP) || orig();
});

hook("SBIconView", "gestureRecognizerShouldBegin:", (self, orig, g) => {
  const name = g.name();
  if (name === TAP) {
    if (!on || !self.isEditing()) return false;
    const [x, y] = g.call("locationInView:", self);
    return x > 14 || y > 14;         // the delete button
  }
  if (name !== NAME) return orig();
  if (live && live.launching) return false;
  // Not asking isShowingContextMenu: it is true from the start of a press. Once the
  // menu is really open, iOS has taken the touch away from here.
  const [x, y] = g.call("translationInView:", self);
  return y < 0 && -y > Math.abs(x) * 1.2 && !self.isEditing()
    && swipeable(self) && !!pairs[bundleOf(self)];
});

// Holding an icon for a moment starts the press that leads to its menu, and that
// would keep a swipe from starting after it.
hook(PAN, "canBePreventedByGestureRecognizer:", (self, orig) => self.name() === NAME ? false : orig());

hook("SBIconView", ACTION, (self, orig, g) => {
  let name = null;
  try { name = g && g.name(); } catch (e) {}   // a real user activity has no name
  if (name === TAP) { if (g.state() === 3) after(0, () => { if (on) showPicker(self); }); return; }
  if (name !== NAME) { orig(); return; }
  const state = g.state();
  try {
    if (state === 1) {
      if (pref("fromIcon")) hookLaunch();
      begin(self);
      cancelPress(self);
      // Measured from here, so the icon does not jump to the finger.
      g.call("setTranslation:inView:", [0, 0], self);
    } else if (live && !live.launching) {
      const distance = Math.max(0, -g.call("translationInView:", self)[1]);
      if (state === 2) track(live, distance);
      else if (state === 3 && live.reveal) {
        // Where a flick would carry the icon counts, not just where it was let go.
        const velocity = -g.call("velocityInView:", self)[1];
        if (distance + velocity * 0.099 >= REVEAL) launch(live); else settle(live);
      } else if (state > 2) settle(live);
    }
  } catch (e) {
    log("swipe failed:", String(e));
    if (live) end(live);
  }
});

// The open animation asks for the app's icon view here. Hooked at the first
// swipe: from then on every app that opens passes through this.
function hookLaunch() {
  if (launchHooked) return;
  launchHooked = true;
  hook("SBFluidSwitcherViewController", "_iconViewForDisplayItem:isVisible:", (self, orig, item, isVisible) => {
    if (!live || !live.launching || !pref("fromIcon") || !item || item.bundleIdentifier() !== live.second) return orig();
    if (isVisible) YES.call("getBytes:length:", isVisible, 1);
    return live.reveal;
  });
}

loadChoices();
attachAll();
every(2, revive);
onSwitch(state => {
  on = state;
  if (!on) {
    if (live) end(live);
    if (picker && picker.open) closePicker();
    removeBadges();
    editing = false;
    for (const g of taps) g.call("setEnabled:", false);
  }
  for (const g of recognizers) g.call("setEnabled:", on);
  if (on) { attachAll(); editingChanged(); }
});
