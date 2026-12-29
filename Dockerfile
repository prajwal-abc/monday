FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev
COPY server ./server
COPY public ./public
ENV HOST=0.0.0.0 PORT=4300 DATA_DIR=/data
VOLUME /data
EXPOSE 4300
CMD ["node", "server/index.js"]
