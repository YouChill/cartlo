# Cartlo

Rodzinna lista zakupow jako PWA — wspoldzielona w czasie rzeczywistym, z inteligentna kategoryzacja produktow.

## Funkcje

- **Wspolna lista zakupow** — wspoldzielona miedzy czlonkami rodziny z synchronizacja w czasie rzeczywistym (Pusher)
- **Inteligentna kategoryzacja** — nowe produkty sa automatycznie klasyfikowane na podstawie podobienstwa semantycznego (pgvector + OpenAI Embeddings)
- **Autouzupelnianie** — podpowiedzi liczone w przegladarce z pobranego raz katalogu produktow (bez rozrozniania polskich znakow, sortowane wg popularnosci), uzupelniane wyszukiwaniem semantycznym
- **Szablony list** — zapisywanie i ponowne uzycie list zakupow z drag & drop, ilosciami i jednostkami
- **Zarzadzanie rodzina** — kody zaproszen, zaproszenia email, odejscie z rodziny; admin usuwa osoby i moze przekazac role. Gdy admin odejdzie, zostaje nim osoba, ktora jest w rodzinie najdluzej. Ostatnia osoba, odchodzac, usuwa rodzine z cala lista
- **Resetowanie hasla** — link „Nie pamietasz hasla?” na ekranie logowania wysyla jednorazowy link (wazny 1h) na email; po ustawieniu nowego hasla uzytkownik jest od razu zalogowany, a na jego adres trafia powiadomienie o zmianie hasla. Zmiana lub reset hasla wylogowuje wszystkie inne urzadzenia
- **PWA** — instalowalna aplikacja z Service Workerem; otwiera sie od razu, takze bez zasiegu, z ostatnia lista zapisana na urzadzeniu (tylko do odczytu, kasowana przy wylogowaniu)
- **Tryb ciemny** — automatyczny i reczny

## Stack technologiczny

| Warstwa      | Technologia                          |
| ------------ | ------------------------------------ |
| Framework    | Next.js 16 (App Router)              |
| Jezyk        | TypeScript                           |
| Baza danych  | PostgreSQL (Neon) + pgvector         |
| ORM          | Drizzle ORM                          |
| Autentykacja | NextAuth.js v5                       |
| Realtime     | Pusher                               |
| UI           | shadcn/ui, Radix UI, Tailwind CSS v4 |
| Embeddingi   | OpenAI text-embedding-3-small        |
| Deploy       | Vercel                               |

## Uruchomienie lokalne

Wymagany Node.js 22.12 lub nowszy.

```bash
# Instalacja zaleznosci
npm install

# Konfiguracja zmiennych srodowiskowych
cp .env.local.example .env.local
# Uzupelnij wartosci w .env.local

# Utworzenie lub aktualizacja bazy danych (z .env.local)
npm run db:migrate

# Seed danych (kategorie + produkty)
# Wykonaj zawartosc drizzle/seed.sql

# Uruchomienie serwera deweloperskiego
npm run dev
```

Aplikacja dostepna pod [http://localhost:3000](http://localhost:3000).

## Zmienne srodowiskowe

| Zmienna                                                         | Opis                                  | Wymagana |
| --------------------------------------------------------------- | ------------------------------------- | -------- |
| `DATABASE_URL`                                                  | Connection string do Neon PostgreSQL  | Tak      |
| `AUTH_SECRET`                                                   | Secret dla NextAuth.js                | Tak      |
| `PUSHER_APP_ID`                                                 | Pusher App ID                         | Tak      |
| `NEXT_PUBLIC_PUSHER_KEY`                                        | Pusher Key (publiczny)                | Tak      |
| `PUSHER_SECRET`                                                 | Pusher Secret                         | Tak      |
| `NEXT_PUBLIC_PUSHER_CLUSTER`                                    | Pusher Cluster (np. `eu`)             | Tak      |
| `OPENAI_API_KEY`                                                | Klucz API OpenAI dla embeddingów      | Nie\*    |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | SMTP dla zaproszen i resetu hasla     | Nie      |
| `NEXT_PUBLIC_APP_URL`                                           | URL aplikacji (linki w emailach)      | Nie      |
| `CRON_SECRET`                                                   | Autoryzacja Vercel Cron (`/api/cron`) | Nie      |

\* Bez `OPENAI_API_KEY` aplikacja dziala normalnie, ale bez inteligentnej kategoryzacji i wyszukiwania semantycznego.

Bez konfiguracji SMTP zaproszenia trzeba wysylac linkiem recznie, a resetowanie hasla jest niedostepne.

Zuzyte i przeterminowane tokeny resetu oraz zakonczone okna limitow prob sa usuwane raz dziennie przez Vercel Cron (`vercel.json` → `/api/cron/cleanup-password-reset-tokens`). Endpoint wymaga naglowka `Authorization: Bearer <CRON_SECRET>`; bez ustawionego `CRON_SECRET` odpowiada 503. Recznie: `curl -X POST -H "Authorization: Bearer $CRON_SECRET" https://your-app.vercel.app/api/cron/cleanup-password-reset-tokens`.

## API dla agenta (/api/v1)

Aplikacja wystawia REST API pozwalajace zewnetrznemu agentowi (np. asystentowi AI) czytac i edytowac liste zakupow rodziny. Klucz API generuje sie per rodzina w **Ustawienia → Klucz API (Agent AI)**; pozycje dodane przez API sa podpisane profilem „Agent". Szczegoly i przyklady: [docs/api.md](docs/api.md).

## Inteligentna kategoryzacja produktow

System wykorzystuje embeddingi wektorowe (OpenAI + pgvector) do automatycznej klasyfikacji produktow:

1. **Dodawanie produktu** — jezeli produkt nie istnieje w bazie, system generuje embedding nazwy i szuka semantycznie podobnych produktow. Jesli znajdzie (cosine similarity > 0.8), przypisuje kategorie najblizszego sasiada. W aplikacji dzieje sie to w tle: pozycja trafia na liste od razu, a kategoria dochodzi chwile pozniej.
2. **Reczna klasyfikacja** — gdy uzytkownik recznie przypisze kategorie, system zapisuje embedding produktu. Przyszle podobne produkty beda auto-kategoryzowane.
3. **Wyszukiwanie** — gdy wyszukiwanie w katalogu zwraca malo wynikow, system uzupelnia je wyszukiwaniem semantycznym.

### Region

Funkcje Vercel dzialaja w `fra1` (`vercel.json`), bo baza Neon jest we Frankfurcie. Po przeniesieniu bazy zmien tez region — kazde zapytanie to osobna podroz do bazy.

### Seedowanie embeddingów

Po pierwszym deployu, wygeneruj embeddingi dla istniejacych produktow:

```bash
curl -X POST https://your-app.vercel.app/api/embeddings/seed \
  -H "Authorization: Bearer YOUR_AUTH_SECRET"
```

## Skrypty

| Skrypt                | Opis                         |
| --------------------- | ---------------------------- |
| `npm run dev`         | Serwer deweloperski          |
| `npm run build`       | Build produkcyjny            |
| `npm run start`       | Serwer produkcyjny           |
| `npm run lint`        | ESLint                       |
| `npm run typecheck`   | Sprawdzenie typow            |
| `npm test`            | Testy (Vitest)               |
| `npm run format`      | Prettier                     |
| `npm run db:generate` | Nowa migracja ze schema.ts   |
| `npm run db:migrate`  | Wykonanie zaleglych migracji |
| `npm run db:studio`   | Drizzle Studio (GUI do bazy) |

## Migracje bazy

Schemat zmienia sie tylko przez pliki w `drizzle/migrations`. Baza sama pamieta, ktore juz wykonano (tabela `drizzle.__drizzle_migrations`).

1. Zmien `lib/db/schema.ts` i uruchom `npm run db:generate -- --name krotki_opis`. Przejrzyj wygenerowany SQL; zmiany danych dopisz recznie.
2. `npm run db:migrate` wykonuje zalegle migracje na bazie z `.env.local`.
3. Na produkcji robi to build na Vercel (`buildCommand` w `vercel.json`), zanim nowa wersja zacznie dzialac. Buildy Preview nie ruszaja bazy. Gdy migracja sie nie uda, zadna z zaleglych nie zostaje w bazie, a wdrozenie jest przerywane. Po poprawce wystarczy wdrozyc ponownie.

Przez chwile po migracji dziala jeszcze stary kod, a po cofnieciu wdrozenia nawet dluzej. **Kazda migracja musi wiec dzialac takze z poprzednia wersja kodu.** Usuwanie kolumn i zaostrzanie regul rozbij na dwa wdrozenia: najpierw kod, ktory juz tego nie potrzebuje, potem migracja. Nie edytuj plikow, ktore trafily juz na produkcje. Jesli w miedzyczasie na `main` weszla inna migracja, usun swoja i wygeneruj ja ponownie, zeby byla najnowsza — inaczej wdrozenie zostanie zatrzymane.

## Dane i duplikaty

Produkt jest na aktywnej liscie rodziny tylko raz, bez wzgledu na wielkosc liter. Gdy cofniesz „kupione”, a ten sam produkt dodano juz ponownie, zostaje nowsza pozycja ze swoja iloscia. Pilnuje tego indeks `shopping_items_active_name_uq`.

## Testy i CI

Testy w `tests/` dzialaja bez zadnej konfiguracji: kazdy plik uruchamia wlasnego Postgresa w pamieci (PGlite) i wykonuje na nim migracje. Sesja, Pusher i OpenAI sa podmienione w `tests/setup.ts`. PGlite wykonuje zapytania po kolei, wiec wyscigow miedzy rownoleglymi zapisami te testy nie wykryja. Osobny test sprawdza, czy do zmian w `lib/db/schema.ts` jest migracja.

Na kazdym PR i po merge do `main` GitHub Actions (`.github/workflows/ci.yml`) uruchamia lint, sprawdzenie typow, testy i build.
