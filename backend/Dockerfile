# Landsight API (silnik w Pythonie + paywall Paddle). Cloud Run podaje port w $PORT (domyślnie 8080);
# lokalnie i w dawnym Docker Space działa jak wcześniej na 7860.
FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1 \
    GDAL_CACHEMAX=256 GDAL_DISABLE_READDIR_ON_OPEN=EMPTY_DIR CPL_VSIL_CURL_ALLOWED_EXTENSIONS=.tif,.TIF,.jp2
# koła rasterio mają własny GDAL, ale potrzebują systemowego libexpat, którego obraz slim (Debian 13) już nie ma
RUN apt-get update && apt-get install -y --no-install-recommends libexpat1 && rm -rf /var/lib/apt/lists/*
RUN useradd -m -u 1000 user
WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt
COPY --chown=user landsight_engine.py api.py paywall.py storage.py ./
USER user
EXPOSE 8080
# jeden proces: kolejka i blokady liczenia są w pamięci procesu; równoległość ustawia --concurrency w Cloud Run
CMD exec uvicorn api:app --host 0.0.0.0 --port ${PORT:-7860} --workers 1 --timeout-keep-alive 75
