FROM node:22-bookworm-slim

# Needs DATABASE_URL (a PostgreSQL connection string, e.g. from Neon) at runtime.
ENV NODE_ENV=production \
    PORT=3000

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY . .
RUN node scripts/copy-vendor.js

USER node
EXPOSE 3000
CMD ["node", "server/server.js"]
