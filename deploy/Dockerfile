FROM node:22-alpine
WORKDIR /app
COPY . .
RUN rm -rf data backups tests && addgroup -S og && adduser -S og -G og && mkdir -p data backups && chown -R og:og /app
USER og
ENV NODE_ENV=production PORT=3000 TRUST_PROXY=1
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1
CMD ["node", "server.js"]
