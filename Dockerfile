# syntax=docker/dockerfile:1
# PC Drop: one small image with the signaling server and the built web app.

# ---- web app ----------------------------------------------------------------
FROM node:24-slim AS web
WORKDIR /src
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/protocol/package.json packages/protocol/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile
COPY packages packages
COPY apps/web apps/web
RUN pnpm --filter @pc-drop/web build \
 && find apps/web/dist -name '*.map' -delete

# ---- server: a fully static (musl) binary, so the runtime image needs no libc ----
FROM rust:1-alpine AS server
RUN apk add --no-cache musl-dev
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates crates
RUN cargo build --release -p pcdrop-signal

# ---- runtime ----------------------------------------------------------------
FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=server /src/target/release/pcdrop-signal /app/pcdrop-signal
COPY --from=web /src/apps/web/dist /app/web
ENV PCDROP_ADDR=0.0.0.0:8080 \
    PCDROP_STATIC_DIR=/app/web \
    RUST_LOG=info
EXPOSE 8080
USER nonroot
ENTRYPOINT ["/app/pcdrop-signal"]
