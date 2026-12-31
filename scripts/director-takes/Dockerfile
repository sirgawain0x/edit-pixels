FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --include=dev
COPY api ./api
COPY shared ./shared
COPY scripts/director-takes/worker.ts ./scripts/director-takes/worker.ts
RUN ./node_modules/.bin/esbuild scripts/director-takes/worker.ts --platform=node --bundle --outfile=/app/worker.cjs
FROM node:22-slim
COPY --from=build /app/worker.cjs /app/worker.cjs
USER node
CMD ["node","/app/worker.cjs"]
