FROM node:22-bookworm-slim AS build

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY index.html tsconfig.json vite.config.ts ./
COPY src ./src
RUN npm run build

FROM nginx:stable-alpine

COPY --from=build /app/dist /usr/share/nginx/html
COPY docker/nginx.conf.template /etc/nginx/templates/default.conf.template

ENV NAVUI_GATEWAY_UPSTREAM=http://gateway:8090
ENV NAVBOT_CAMERA_UPSTREAM=http://camera:1984

EXPOSE 80
