FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json seed.json start.mjs reset.mjs server.mjs access.mjs users.mjs notes.mjs ./
USER node
EXPOSE 3000
CMD ["node", "start.mjs", "3000"]
