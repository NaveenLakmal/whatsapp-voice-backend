FROM node:22-slim

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
COPY scripts/build-voip-engine.mjs ./scripts/build-voip-engine.mjs
COPY vendor/voip-engine/package.json ./vendor/voip-engine/

RUN npm ci

COPY . .
RUN npm run build

EXPOSE 3002

ENV NODE_ENV=production
ENV PORT=3002
ENV MALLOC_ARENA_MAX=2

CMD ["npm", "run", "start:prod"]
