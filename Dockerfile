# Hardened image for the brain and the inspection UI.
# Digest of node:26-bookworm-slim looked up 2026-11-22.
# The image does not migrate on start. Run pnpm db:migrate as the owner first,
# then start with NODE_ENV=production and DATABASE_MIGRATE=off.
FROM node:26-bookworm-slim@sha256:5df79989ed685e09f0a98019db4cebfb22fb9df1a53c0161664a011f7ff6b0f1

RUN apt-get update \
	&& apt-get install -y --no-install-recommends ca-certificates \
	&& rm -rf /var/lib/apt/lists/* \
	&& groupadd --gid 10001 nick \
	&& useradd --uid 10001 --gid 10001 --home-dir /app --shell /usr/sbin/nologin nick

WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN npm install -g pnpm@10.33.4 \
	&& pnpm install --frozen-lockfile \
	&& pnpm store prune

COPY tsconfig.json ./
COPY src ./src
COPY config ./config

USER 10001:10001
ENV NODE_ENV=production \
	DATABASE_MIGRATE=off \
	ADMIN_HOST=127.0.0.1 \
	BRAIN_HOST=127.0.0.1

EXPOSE 4300
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
	CMD node --input-type=module -e "fetch('http://127.0.0.1:4300/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["pnpm", "brain"]
