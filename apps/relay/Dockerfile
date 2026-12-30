FROM node:22-alpine
WORKDIR /srv
COPY package.json package-lock.json* ./
RUN npm install --omit=dev || npm install
COPY tsconfig.json ./
COPY src ./src
RUN npm install && npm run build && npm prune --omit=dev
EXPOSE 8080
ENV PORT=8080
CMD ["node", "dist/index.js"]
