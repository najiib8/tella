FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production DB_PATH=/data/tella.db
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 3000
CMD ["node", "server/index.js"]
