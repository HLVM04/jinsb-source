# HLVM's jinsb source

Tweaks for [jinsb](https://github.com/34306/jinsb) on iOS 27. In jinsb, open **Sources** and add:

```
https://raw.githubusercontent.com/HLVM04/jinsb-source/main
```

| Tweak | What it does |
| --- | --- |
| SwipeLaunch | Swipe up on a Home Screen icon to open a second app |

### SwipeLaunch

Hold the Home Screen until the icons jiggle, then tap an icon to choose the app a swipe up on it opens.
Icons that have one show it as a small badge. Notes opens Contacts to begin with.

After an update, close jinsb, open it again and inject.

The scripts are in `source/`. `repo.json` and `packages/` are made from them with jinsb's `make_source.py`.
