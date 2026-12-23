FROM node:24-alpine
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3080
ENV HOST=0.0.0.0

COPY package.json ./
RUN npm install --omit=dev
COPY server.js ./
COPY api ./api
COPY lib ./lib
COPY db ./db
COPY public ./public

EXPOSE 3080
CMD ["node", "server.js"]
