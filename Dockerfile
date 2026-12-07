FROM node:20-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
RUN mkdir -p data && chown -R node:node /app
USER node
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0 DB_PATH=/app/data/db.json
EXPOSE 3000
VOLUME ["/app/data"]
CMD ["node", "src/server.js"]
