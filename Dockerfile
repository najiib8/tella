FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production DB_PATH=/data/tella.db
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
RUN chmod +x docker-start.sh
EXPOSE 3000
# Starts as root only to make the storage writable, then runs the app as the limited "node" user
ENTRYPOINT ["./docker-start.sh"]
CMD ["node", "server/index.js"]
