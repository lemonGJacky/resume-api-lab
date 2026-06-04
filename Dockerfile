ARG NODE_BASE_IMAGE=swr.cn-north-4.myhuaweicloud.com/ddn-k8s/docker.io/library/node:20-alpine
FROM ${NODE_BASE_IMAGE}

WORKDIR /app

RUN sed -i 's/dl-cdn.alpinelinux.org/mirrors.aliyun.com/g' /etc/apk/repositories \
  && apk add --no-cache poppler-utils

COPY package.json ./
RUN npm install --omit=dev --registry=https://registry.npmmirror.com

COPY server.js ./server.js
COPY public ./public

ENV NODE_ENV=production
ENV PORT=3099

EXPOSE 3099

CMD ["npm", "start"]
