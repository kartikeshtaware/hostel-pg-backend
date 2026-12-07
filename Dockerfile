FROM node:22-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npx nest build && npm prune --omit=dev

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
RUN mkdir -p /app/storage && chown -R node:node /app
USER node
EXPOSE 4000
CMD ["sh", "-c", "node dist/src/database/migrate.js && ([ \"$SEED_DEMO\" = \"1\" ] && node dist/src/database/seed.js || true) && node dist/src/main.js"]
