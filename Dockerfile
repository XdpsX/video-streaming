FROM node:24.22.1-bookworm-slim

WORKDIR /workspace

COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/storage/package.json packages/storage/package.json
COPY tools/storage-spike/package.json tools/storage-spike/package.json

RUN npm ci

COPY . .

RUN npm run build

CMD ["npm", "run", "dev:api"]
