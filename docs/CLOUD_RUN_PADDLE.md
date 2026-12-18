# Backend na Cloud Run i paywall Paddle (bez bazy SQL)

> **Stan (18.12.2026):** backend działa na Cloud Run, płatności przetestowane w Paddle sandbox. Na landsight.pl opłata jest wyłączona (`PAYWALL=0`) do startu produkcyjnego Paddle (konto produkcyjne, zatwierdzenie domeny, dokumenty w `site/legal/` z uzupełnionymi danymi). Włączenie: `PAYWALL=1` i dowolny push na `main`.

## Architektura
- **Cloud Run** `landsight-api` w `europe-central2` (Warszawa), obraz z `backend/Dockerfile`.
  - Rozliczanie CPU tylko w trakcie żądań (`--cpu-throttling`), `--min-instances 0` (bez ruchu 0 zł), `--cpu-boost`.
  - `--cpu 2 --memory 4Gi --concurrency 4 --timeout 900 --max-instances 3` (limit kosztów).
- **Cloud Storage** zamiast bazy: kubeł `GCS_BUCKET`.
  - `reports/<klucz>/<wersja>.json.gz`: pełny raport z warstwami, liczony raz; usuwany po 90 dniach.
  - `txn/<id>.json`: transakcje Paddle (stan i skrót `claim`).
  - `locks/<klucz>.json`: znacznik „liczę”, żeby dwie instancje nie liczyły tego samego raportu (zapis warunkowy `if_generation_match=0`).
- **Secret Manager**: klucz API Paddle, sekret webhooka, sekret do podpisywania tokenów. Trzy aktywne sekrety mieszczą się w darmowym limicie.
- **Cloudflare Worker** bez zmian: dalej serwuje stronę i pośredniczy w źródłach danych.
  - Przeglądarka rozmawia z Cloud Run wprost (CORS `CORS_ORIGINS`).
  - Liczenie pełnego raportu może trwać dłużej niż limit odpowiedzi proxy Cloudflare (~100 s).

## Przepływ płatności
1. Raport na żądanie (`#r-…`) z `LS_CONFIG.paywall`:
   - za darmo widać werdykt, mapę i etap 1 listy;
   - etapy 2–4, karty szczegółów i PDF są zablokowane;
   - pod werdyktem jest blok „Pełny raport” (`#pay`, `payApply`).
   - Raporty demo są zawsze w całości.
2. `POST /v1/checkout` tworzy transakcję w Paddle API.
   - Cenę ustala serwer (`PADDLE_PRICE_ID`).
   - `custom_data` = `{report_key, claim_hash}`.
   - Przeglądarka dostaje `transaction_id` i jednorazowy `claim` (localStorage `landsight.paypend`), potem otwiera `Paddle.Checkout.open({transactionId})`.
3. Webhook `POST /v1/paddle/webhook` (zdarzenia `transaction.paid`, `transaction.completed`) sprawdza:
   - `Paddle-Signature` (HMAC-SHA256 z `ts:treść`, okno 5 min, kilka `h1` przy rotacji sekretu);
   - status transakcji;
   - cenę z listy dozwolonych;
   - zgodność `custom_data` z transakcją utworzoną przez serwer.
4. `GET /v1/unlock/status?txn&claim`:
   - wydaje podpisany token HMAC (`UNLOCK_SECRET`, ważny `UNLOCK_TTL_DAYS`, domyślnie 365 dni) dla jednego raportu;
   - gdy webhook jeszcze nie doszedł, serwer sam pyta Paddle API.
   - Token trafia do localStorage `landsight.unlock`. Ponowne wejście nie wymaga płacenia; zgubiony token odtwarza ten sam `claim`.
5. `POST /v1/report` z `Authorization: Bearer <token>`:
   - zwraca pełny raport z Cloud Storage;
   - jeśli go nie ma, liczy raz w ramach żądania (CPU przydzielone) i zapisuje;
   - bez tokenu odpowiada 402.

**Co jest egzekwowane na serwerze, a co nie:**
- Na serwerze: pełne dane z serwera (silnik referencyjny w Pythonie) i wydanie tokenu.
- Tylko widok w przeglądarce: blokada etapów 2–4. Silnik w przeglądarce i źródła publiczne (GUGiK, ISOK, OSM) liczą je na urządzeniu użytkownika.
- Żeby i one były płatne nie do obejścia, raport trzeba liczyć wyłącznie na serwerze (więcej kosztu Cloud Run).

## Zmienne i sekrety
| Nazwa | Gdzie | Opis |
|---|---|---|
| `PADDLE_API_KEY` | Secret Manager `paddle-api-key` | klucz API Paddle (transakcje: odczyt i zapis) |
| `PADDLE_WEBHOOK_SECRET` | Secret Manager `paddle-webhook-secret` | sekret powiadomień (destination) |
| `UNLOCK_SECRET` | Secret Manager `landsight-unlock-secret` | losowy, generuje `scripts/gcp_setup.sh` |
| `PADDLE_ENV` | zmienna | `sandbox` albo `production` |
| `PADDLE_PRICE_ID` | zmienna | cena raportu (`pri_…`); `PADDLE_EXTRA_PRICE_IDS` opcjonalnie |
| `PADDLE_CLIENT_TOKEN` | zmienna | publiczny token Paddle.js |
| `PRICE_LABEL` | zmienna | tekst ceny na przycisku, np. „29 zł” |
| `GCS_BUCKET` | zmienna | kubeł (bez niej: katalog `STORE_DIR`, tylko lokalnie) |
| `CORS_ORIGINS` | zmienna | domeny strony |
| `UNLOCK_TTL_DAYS`, `CHECKOUT_PER_HOUR`, `LEGACY_JOBS` | zmienna | 365, 20, `0` na Cloud Run (kolejka `/jobs` w tle nie dostaje CPU) |

Paywall włącza się dopiero, gdy są cztery pierwsze wartości. Bez nich `/v1/config` daje `paywall:false`, a strona działa jak dotąd.

**Zmienne repozytorium GitHub:**
- `GCP_PROJECT`, `GCP_WIF_PROVIDER`, `GCP_DEPLOY_SA`, `GCS_BUCKET`, `PADDLE_*`, `PRICE_LABEL` (workflow `cloudrun.yml`);
- `BACKEND_URL` i `PAYWALL=1` (workflow `deploy.yml`, wpisuje je do `config.js`).

Sekretów nie ma w GitHubie: logowanie przez Workload Identity Federation.

## Uruchomienie
1. `PROJECT=… GITHUB_REPO=JaxonNkl/Landsight ./scripts/gcp_setup.sh`:
   - włącza API, tworzy kubeł z regułami usuwania, konta usług i sekrety;
   - wartości Paddle wpisujesz w terminalu;
   - konfiguruje Workload Identity Federation.
2. Ustaw zmienne repozytorium (lista wyżej) i uruchom workflow „Deploy Cloud Run”.
3. W Paddle (najpierw sandbox):
   - cena;
   - token klienta;
   - powiadomienia `transaction.paid` i `transaction.completed` na `<adres usługi>/v1/paddle/webhook`;
   - domyślny link płatności na `https://landsight.pl/`;
   - zatwierdzona domena.
4. `BACKEND_URL=<adres usługi>`, `PAYWALL=1` i wdrożenie strony.

Test lokalny bez sieci: `python3 backend/test_paywall.py`.

## Pierwsze wdrożenie: znane problemy

- `PERMISSION_DENIED … caller does not have permission to act as service account` przy budowaniu: nowe projekty budują obraz w Cloud Build na domyślnym koncie Compute (`<numer>-compute@developer.gserviceaccount.com`). Konto wdrażające potrzebuje na nim `roles/iam.serviceAccountUser`, a samo konto Compute `roles/run.builder` (robi to już `scripts/gcp_setup.sh`).
- `container failed to start and listen on the port … PORT=8080`: przyczyna jest w dzienniku rewizji (`gcloud logging read 'resource.type="cloud_run_revision" AND resource.labels.service_name="landsight-api" AND textPayload:"Error"' --limit 10 --format 'value(textPayload)'`). Tak wyszło `ImportError: libexpat.so.1` (rasterio w obrazie `python:3.12-slim`), stąd `libexpat1` w `Dockerfile`.
- Panel Paddle Billing nie ma już menu „Developer tools”: klucze API i tokeny klienta są pod `sandbox-vendors.paddle.com/authentication-v2` (strona `/authentication` z „Generate Auth Code” to Paddle Classic, nie działa z tym backendem), powiadomienia w „Events”. Klucz API potrzebuje tylko Transactions (Read, Write) i Prices (Read).
- Wdrożenie strony (`deploy.yml`) rusza tylko przy zmianie na `main`: po ustawieniu `BACKEND_URL` i `PAYWALL=1` trzeba wypchnąć dowolną zmianę, żeby `config.js` dostał `paywall: true`.
