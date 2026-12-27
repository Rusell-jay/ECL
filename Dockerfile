# ECL — Emergency Loan System
# Single-user Express app whose database is an Excel workbook on disk.
# Mount a persistent volume at /var/data so ECL-Database.xlsx (and its
# backups in /var/data/backups) survive restarts and redeploys.
FROM node:24-slim

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    ECL_DATA_FILE=/var/data/ECL-Database.xlsx

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server.js ./
COPY src ./src
COPY public ./public

RUN mkdir -p /var/data
VOLUME ["/var/data"]
EXPOSE 3000

CMD ["node", "server.js"]
