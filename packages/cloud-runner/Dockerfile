# OrgSaathi Cloud Runner worker image.
# Build from the repository root:
#   docker build -f packages/cloud-runner/Dockerfile -t orgsaathi-cloud-runner .
FROM node:22-bookworm-slim

WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/runner/package.json packages/runner/
COPY packages/salesforce/package.json packages/salesforce/
COPY packages/playwright-driver/package.json packages/playwright-driver/
COPY packages/cloud-runner/package.json packages/cloud-runner/
RUN npm ci --omit=dev --ignore-scripts || npm install --omit=dev --ignore-scripts

COPY tsconfig.base.json ./
COPY packages/core packages/core
COPY packages/runner packages/runner
COPY packages/salesforce packages/salesforce
COPY packages/playwright-driver packages/playwright-driver
COPY packages/cloud-runner packages/cloud-runner
RUN npm run build --workspace=@orgsaathi/cloud-runner \
 && npx playwright install --with-deps chromium

ENV NODE_ENV=production
# Job bundle + report paths are supplied by the hosting platform.
ENV ORGSAATHI_JOB_BUNDLE=/jobs/bundle.json
CMD ["node", "packages/cloud-runner/dist/src/worker.js"]
