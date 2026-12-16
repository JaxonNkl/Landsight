#!/usr/bin/env bash
# Jednorazowa konfiguracja Google Cloud dla backendu Landsight (Cloud Run + Cloud Storage + Secret Manager), bez bazy SQL.
# Użycie: PROJECT=moj-projekt GITHUB_REPO=JaxonNkl/Landsight ./scripts/gcp_setup.sh
# Wartości sekretów wpisujesz sam, gdy skrypt o nie poprosi (nie trafiają do repozytorium ani do historii powłoki).
set -euo pipefail
: "${PROJECT:?ustaw PROJECT}"; : "${GITHUB_REPO:?ustaw GITHUB_REPO (właściciel/nazwa)}"
REGION=${REGION:-europe-central2}
BUCKET=${BUCKET:-$PROJECT-landsight}
SA=landsight-api@$PROJECT.iam.gserviceaccount.com
DEPLOY=landsight-deploy@$PROJECT.iam.gserviceaccount.com
NUM=$(gcloud projects describe "$PROJECT" --format 'value(projectNumber)')

gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
  secretmanager.googleapis.com storage.googleapis.com iamcredentials.googleapis.com --project "$PROJECT"

# kubeł: raporty (cache) usuwane po 90 dniach, znaczniki liczenia po 1 dniu; transakcje zostają (dowód zakupu)
gcloud storage buckets describe "gs://$BUCKET" >/dev/null 2>&1 || \
  gcloud storage buckets create "gs://$BUCKET" --project "$PROJECT" --location "$REGION" --uniform-bucket-level-access --public-access-prevention
cat > /tmp/landsight-lifecycle.json <<'J'
{"rule":[{"action":{"type":"Delete"},"condition":{"age":90,"matchesPrefix":["reports/"]}},
         {"action":{"type":"Delete"},"condition":{"age":1,"matchesPrefix":["locks/"]}}]}
J
gcloud storage buckets update "gs://$BUCKET" --lifecycle-file /tmp/landsight-lifecycle.json

# konto usługi Cloud Run: tylko ten kubeł i trzy sekrety
gcloud iam service-accounts describe "$SA" --project "$PROJECT" >/dev/null 2>&1 || \
  gcloud iam service-accounts create landsight-api --project "$PROJECT" --display-name "Landsight API (Cloud Run)"
gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" --member "serviceAccount:$SA" --role roles/storage.objectAdmin >/dev/null

secret() {   # nazwa, opis; wartość czytana z terminala bez echa
  gcloud secrets describe "$1" --project "$PROJECT" >/dev/null 2>&1 || gcloud secrets create "$1" --project "$PROJECT" --replication-policy automatic
  read -r -s -p "$2 (Enter = pomiń, zostaje obecna wersja): " v; echo
  # wklejanie w Cloud Shell (bracketed paste) dokleja ESC[200~ … ESC[201~, a Paddle odrzuca taki nagłówek (400 bez treści)
  v=$(printf '%s' "$v" | sed $'s/\x1b\\[20[01]~//g' | tr -d '[:space:][:cntrl:]')
  if [ -n "$v" ]; then printf '%s' "$v" | gcloud secrets versions add "$1" --project "$PROJECT" --data-file=- >/dev/null; fi
  gcloud secrets add-iam-policy-binding "$1" --project "$PROJECT" --member "serviceAccount:$SA" --role roles/secretmanager.secretAccessor >/dev/null
}
secret paddle-api-key "Klucz API Paddle (Developer tools → Authentication, uprawnienia transaction read/write)"
secret paddle-webhook-secret "Sekret powiadomień Paddle (Developer tools → Notifications → destination)"
if ! gcloud secrets versions list landsight-unlock-secret --project "$PROJECT" --limit 1 --format 'value(name)' 2>/dev/null | grep -q .; then
  gcloud secrets create landsight-unlock-secret --project "$PROJECT" --replication-policy automatic 2>/dev/null || true
  head -c 48 /dev/urandom | base64 | tr -d '\n' | gcloud secrets versions add landsight-unlock-secret --project "$PROJECT" --data-file=- >/dev/null
fi
gcloud secrets add-iam-policy-binding landsight-unlock-secret --project "$PROJECT" --member "serviceAccount:$SA" --role roles/secretmanager.secretAccessor >/dev/null

# wdrożenie z GitHub Actions przez Workload Identity Federation (bez kluczy JSON)
gcloud iam service-accounts describe "$DEPLOY" --project "$PROJECT" >/dev/null 2>&1 || \
  gcloud iam service-accounts create landsight-deploy --project "$PROJECT" --display-name "Landsight deploy (GitHub Actions)"
for r in roles/run.admin roles/cloudbuild.builds.editor roles/artifactregistry.admin roles/storage.admin roles/serviceusage.serviceUsageConsumer; do
  gcloud projects add-iam-policy-binding "$PROJECT" --member "serviceAccount:$DEPLOY" --role "$r" --condition None >/dev/null
done
gcloud iam service-accounts add-iam-policy-binding "$SA" --project "$PROJECT" --member "serviceAccount:$DEPLOY" --role roles/iam.serviceAccountUser >/dev/null
# `gcloud run deploy --source` buduje obraz w Cloud Build na domyślnym koncie Compute (nowe projekty):
# wdrażający musi móc działać jako ono, a ono potrzebuje roli budowania dla Cloud Run
BUILD_SA=$NUM-compute@developer.gserviceaccount.com
gcloud iam service-accounts add-iam-policy-binding "$BUILD_SA" --project "$PROJECT" --member "serviceAccount:$DEPLOY" --role roles/iam.serviceAccountUser >/dev/null
gcloud projects add-iam-policy-binding "$PROJECT" --member "serviceAccount:$BUILD_SA" --role roles/run.builder --condition None >/dev/null
gcloud iam workload-identity-pools describe github --project "$PROJECT" --location global >/dev/null 2>&1 || \
  gcloud iam workload-identity-pools create github --project "$PROJECT" --location global --display-name GitHub
gcloud iam workload-identity-pools providers describe github --project "$PROJECT" --location global --workload-identity-pool github >/dev/null 2>&1 || \
  gcloud iam workload-identity-pools providers create-oidc github --project "$PROJECT" --location global --workload-identity-pool github \
    --issuer-uri https://token.actions.githubusercontent.com \
    --attribute-mapping "google.subject=assertion.sub,attribute.repository=assertion.repository" \
    --attribute-condition "assertion.repository=='$GITHUB_REPO'"
gcloud iam service-accounts add-iam-policy-binding "$DEPLOY" --project "$PROJECT" --role roles/iam.workloadIdentityUser \
  --member "principalSet://iam.googleapis.com/projects/$NUM/locations/global/workloadIdentityPools/github/attribute.repository/$GITHUB_REPO" >/dev/null

cat <<T

Gotowe. Ustaw zmienne repozytorium GitHub (Settings → Secrets and variables → Actions → Variables):
  GCP_PROJECT=$PROJECT
  GCP_WIF_PROVIDER=projects/$NUM/locations/global/workloadIdentityPools/github/providers/github
  GCP_DEPLOY_SA=$DEPLOY
  GCS_BUCKET=$BUCKET
  PADDLE_ENV=sandbox            (po testach: production)
  PADDLE_PRICE_ID=pri_…         (cena raportu w Paddle)
  PADDLE_CLIENT_TOKEN=test_…    (token klienta Paddle.js; publiczny)
  PRICE_LABEL=29 zł
Po pierwszym wdrożeniu Cloud Run: BACKEND_URL=<adres usługi> i PAYWALL=1 (włącza blokadę w buildzie strony),
a w Paddle powiadomienia (transaction.paid, transaction.completed) na <adres usługi>/v1/paddle/webhook
i domyślny link płatności (Checkout → Default payment link) na https://landsight.pl/.
T
