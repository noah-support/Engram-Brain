# PostgreSQL 18 with pgvector (search by meaning) and pg_textsearch (keyword search).
FROM pgvector/pgvector:1.0.0-pg18-trixie
ARG TARGETARCH
ARG TEXTSEARCH=1.7.0
ADD https://github.com/timescale/pg_textsearch/releases/download/v${TEXTSEARCH}/pg-textsearch-v${TEXTSEARCH}-pg18-${TARGETARCH}.zip /tmp/ts.zip
RUN apt-get update && apt-get install -y --no-install-recommends unzip pgbackrest \
 && mkdir /tmp/ts && unzip -q /tmp/ts.zip -d /tmp/ts \
 && (find /tmp/ts -name '*.deb' -exec dpkg -i {} + ) \
 && rm -rf /tmp/ts /tmp/ts.zip /var/lib/apt/lists/*
CMD ["postgres", "-c", "shared_preload_libraries=pg_textsearch"]
