# HLVM's jinsb source

Tweaks for [jinsb](https://github.com/34306/jinsb) on iOS 27. In jinsb, open **Sources** and add:

```
https://hlvm04.github.io/jinsb-source
```

| Tweak | What it does |
| --- | --- |
| SwipeLaunch | Swipe up on a Home Screen icon to open a second app |

### SwipeLaunch

Notes opens Contacts to begin with. Choose your own in jinsb's Tweaks tab, with the names under the
icons or bundle identifiers: `Mail = App Store, Notes = Contacts`.

After an update, close jinsb, open it again and inject.

The scripts are in `source/`. `repo.json` and `packages/` are made from them with jinsb's `make_source.py`.
