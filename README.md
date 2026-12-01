# Tartozáskezelő

Egyszerű webapp: ki mennyivel tartozik nekem (és én kinek), pénzben (Ft / €) vagy kölcsönadott tárgyban.
Minden személynek saját, titkos linkje van, amin **csak a saját tételeit** látja, a teljes előzménnyel együtt.
Szerkeszteni nem tud, csak megjegyzést írhat, és jelezheti, hogy „utaltam” / „visszaadtam” (ezt én hagyom jóvá).

## Részek

| Hol | Mi |
|---|---|
| `web/index.html` | saját (admin) felület, e-mail + jelszó belépéssel |
| `web/megosztas.html#<token>` | a megosztott oldal, amit az adós lát |
| `web/icons/`, `web/manifest.webmanifest` | az app ikonja (napszemüveges póni pénzzel) és a telefonos „Főképernyőhöz adás” beállítás |
| `web/config.js` | a Supabase-projekt **nyilvános** címe és kulcsa |
| `supabase/schema.sql` | adatbázis: táblák, napló, jogosultság, függvények |
| `tests/` | helyi tesztek (adatbázis + böngészős végigkattintás) |
| `.github/workflows/pages.yml` | a `web/` közzététele GitHub Pages-en |

## Szabályok, ahogy működik

- **Egyenleg:** pénznemenként külön (Ft és € nem keveredik). Tételenként: összeg − jóváhagyott törlesztések.
- **„Utaltam” / „visszaadtam”:** csak ott, ahol ő tartozik nekem; jóváhagyásig nem számít bele; elutasítás is látszik.
- **Lezárás:** ha hátralék maradt, az lezáráskor **elengedettnek** számít (nem kerül az egyenlegbe). Újranyitható.
- **Törlés:** csak „törölt” jelölés: az egyenlegből kimarad, az előzményben megmarad, visszaállítható.
- **Napló:** minden felvétel, javítás (mi volt → mi lett), lezárás, törlés, jóváhagyás és megjegyzés bekerül;
  az adós a saját tételeinek előzményét látja, a link ki/bekapcsolását csak én.
- **Határidő:** pénznél és tárgynál is megadható, nem kötelező; lejárt nyitott tételnél „Lejárt” címke.
- **Link:** személyenként egy állandó, 64 karakteres véletlen token; nem generálható újra, de **kikapcsolható**
  (ilyenkor semmit nem mutat), és visszakapcsolva ugyanaz a link működik.

## Biztonság

A böngésző a táblákat közvetlenül nem éri el (jogok visszavonva, RLS bekapcsolva, szabály nélkül).
Minden művelet ellenőrzött függvényen megy: `admin_*` csak a bejelentkezett tulajdonosnak, a saját adatain;
`share_*` a tokennel, csak az adott személyre, csak ha a link be van kapcsolva.
A `config.js`-ben lévő *publishable* kulcs nyilvános, ez így rendben van. A **secret / service_role kulcs soha ne kerüljön a tárolóba.**
Az oldalak `noindex` jelölést kapnak, és nem küldenek hivatkozót (referrer) más oldalaknak.

## Beállítás (egyszer)

1. **Supabase → SQL Editor:** a `supabase/schema.sql` teljes tartalma → Run. (Újrafuttatható, ha változik.)
2. **Supabase → Authentication → Sign In / Providers:** „Allow new users to sign up” kikapcsolva.
3. **Supabase → Authentication → Users → Add user:** saját e-mail + jelszó, „Auto Confirm User” bepipálva.
4. **GitHub → Settings → Pages → Source: GitHub Actions.** A `main` ág minden frissítése után közzéteszi a `web/` mappát.

## Tesztek (helyi gépen)

Kell hozzá egy PostgreSQL 16 (alapértelmezés: `/tmp` socket, 55432-es port, `postgres` felhasználó; `PGHOST`, `PGPORT`, `PGUSER` változókkal állítható) és Node 22.

```sh
npm install
npm test              # adatbázis: jogosultság, elkülönítés, jóváhagyás, napló
node tests/e2e.mjs    # böngészős végigkattintás (Playwright kell hozzá)
```

A tesztek a `tests/supabase_stub.sql`-lel utánozzák a Supabase szerepeit és az `auth.uid()`-t, a `tests/server.mjs`
pedig a két használt Supabase-végpontot. Az élő Supabase-t ezek nem helyettesítik.
