# RoadDeck : classement VTC. Aucune dépendance npm (SQLite par le module node:sqlite intégré à Node 24).
FROM node:24-alpine
ENV NODE_ENV=production \
    LB_HOST=0.0.0.0 \
    LB_PORT=3390 \
    LB_DB=/data/leaderboard.db
WORKDIR /app
COPY package.json ./
COPY src ./src
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 3390
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3390/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/index.js"]
