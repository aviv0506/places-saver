# שומר מקומות (Places Saver)

Personal place saver: search Google Maps places, save them with a category, note, photos, rating and visit date, and see them on a map.

- Hosting: GitHub Pages (`.github/workflows/pages.yml`), live at https://aviv0506.github.io/places-saver/
- Data and sign-in: Firebase project `places-saver-app` (Firestore, Google sign-in). Rules: each user can read/write only `users/{uid}/**`.
- Maps and place search: Google Cloud project "Places Saver" (`inbound-acolyte-517619-j8`), Maps JavaScript API + Places API (New). The browser key is not in this repo: the app asks for it once and stores it in the user's own Firestore settings. The key is restricted to `https://aviv0506.github.io/*`.
- Photos are compressed in the browser (max 1200px JPEG) and stored as Firestore documents under `users/{uid}/photos`.
