FROM nginxinc/nginx-unprivileged:stable-alpine

COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY dist-primary/ /usr/share/nginx/html/demos/city/

EXPOSE 8080
