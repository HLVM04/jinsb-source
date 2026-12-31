# HLVM's jinsb source

Tweaks for [jinsb](https://github.com/34306/jinsb) on iOS 27. In jinsb, open **Sources** and add:

```
https://raw.githubusercontent.com/HLVM04/jinsb-source/main
```

| Tweak | What it does |
| --- | --- |
| SwipeLaunch | Swipe up on a Home Screen icon to open a second app |

### SwipeLaunch

Notes opens Contacts to begin with. To choose your own, hold the Home Screen until the icons jiggle,
tap an icon, then tap the app a swipe up on it should open. Tap the icon twice for none. Pairs can also
be typed in jinsb's Tweaks tab, with the names under the icons: `Mail = App Store, Maps = Calendar`.

After an update, close jinsb, open it again and inject.

The scripts are in `source/`. `repo.json` and `packages/` are made from them with jinsb's `make_source.py`.
