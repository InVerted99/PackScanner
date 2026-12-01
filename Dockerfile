FROM node:22-bookworm-slim

# Needs the settings in the README (SUPABASE_URL, SUPABASE_ANON_KEY, DATABASE_URL, DATABASE_CA_CERT, ...) at runtime.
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
