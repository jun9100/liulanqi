FROM mcr.microsoft.com/playwright:v1.59.1-noble

WORKDIR /app

ENV BROWSER_SERVICE_RUNTIME=local
ENV BROWSER_HEADLESS=true
ENV BROWSER_SERVICE_PORT=8787
ENV BROWSERBASE_PROJECT_ID=proj-local
ENV BROWSERBASE_DATA_DIR=/data/browserbase-like

COPY . .

RUN npm ci
RUN npm run build

EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8787/health').then(r => { if (!r.ok) process.exit(1); }).catch(() => process.exit(1))"

CMD ["node", "apps/browser-service/dist/index.js"]
