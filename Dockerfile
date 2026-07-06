FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages ./packages
RUN npm ci --ignore-scripts

FROM deps AS build
COPY tsconfig.json tsconfig.base.json eslint.config.js vitest.config.ts ./
RUN npm run build

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
ENV ARCHON_FAIL_CLOSED=true
WORKDIR /app
RUN addgroup -S archon && adduser -S archon -G archon
COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/packages ./packages
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
USER archon
EXPOSE 8443
CMD ["node", "packages/cli/dist/index.js", "server", "start", "--host", "0.0.0.0", "--port", "8443"]
