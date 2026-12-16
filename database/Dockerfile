FROM postgres:15-alpine

COPY init.sql /opt/pop/init.sql
COPY init-db.sh /docker-entrypoint-initdb.d/01-pop-init.sh

RUN chmod 0755 /docker-entrypoint-initdb.d/01-pop-init.sh
