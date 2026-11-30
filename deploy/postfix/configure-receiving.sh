#!/bin/sh
set -eu

driver="$(printf '%s' "${LANQIN_DB_DRIVER:-sqlite}" | tr '[:upper:]' '[:lower:]')"
case "$driver" in
  ''|sqlite|sqlite3)
    prefix=sqlite
    recipient="d.name=lower(substr('%s',instr('%s','@')+1)) AND m.local_part=lower(CASE WHEN instr(substr('%s',1,instr('%s','@')-1),'+')>0 THEN substr(substr('%s',1,instr('%s','@')-1),1,instr(substr('%s',1,instr('%s','@')-1),'+')-1) ELSE substr('%s',1,instr('%s','@')-1) END)"
    ;;
  mysql)
    prefix=mysql
    recipient="d.name=LOWER(SUBSTRING_INDEX('%s','@',-1)) AND m.local_part=LOWER(SUBSTRING_INDEX(SUBSTRING_INDEX('%s','@',1),'+',1))"
    ;;
  pg|pgsql|postgres|postgresql)
    prefix=pgsql
    recipient="d.name=lower(split_part('%s','@',2)) AND m.local_part=lower(split_part(split_part('%s','@',1),'+',1))"
    ;;
  *) exit 1 ;;
esac

write_map() {
  path="$1"
  query="$2"
  if [ "$prefix" = sqlite ]; then
    printf 'dbpath = /data/lanqin.db\nquery = %s\n' "$query" >"$path"
  else
    for name in LANQIN_DB_HOST LANQIN_DB_PORT LANQIN_DB_NAME LANQIN_DB_USER LANQIN_DB_PASSWORD; do
      eval "value=\${$name:-}"
      [ -n "$value" ] || exit 1
      [ "$(printf '%s' "$value" | tr -d '\r\n')" = "$value" ] || exit 1
    done
    {
      printf 'hosts = %s:%s\n' "$LANQIN_DB_HOST" "$LANQIN_DB_PORT"
      printf 'dbname = %s\nuser = %s\npassword = %s\n' "$LANQIN_DB_NAME" "$LANQIN_DB_USER" "$LANQIN_DB_PASSWORD"
      printf 'query = %s\n' "$query"
    } >"$path"
  fi
  chown root:postfix "$path"
  chmod 0640 "$path"
}

selection="FROM mailboxes m JOIN domains d ON d.id=m.domain_id LEFT JOIN mailbox_management mm ON mm.mailbox_id=m.id AND mm.owner_user_id=m.user_id WHERE $recipient AND (m.status<>'active' OR COALESCE(mm.receiving_paused,0)<>0)"
access="${prefix}:/etc/postfix/${prefix}-mailbox-receiving.cf"
transport="${prefix}:/etc/postfix/${prefix}-mailbox-receiving-transport.cf"
write_map "/etc/postfix/${prefix}-mailbox-receiving.cf" "SELECT CASE WHEN m.status<>'active' THEN '550 5.2.1 Recipient mailbox is unavailable' ELSE '450 4.2.1 Recipient mailbox receiving is paused' END $selection"
write_map "/etc/postfix/${prefix}-mailbox-receiving-transport.cf" "SELECT CASE WHEN m.status<>'active' THEN 'error:5.2.1 Recipient mailbox is unavailable' ELSE 'retry:4.2.1 Recipient mailbox receiving is paused' END $selection"

current="$(postconf -h smtpd_recipient_restrictions)"
case "$current" in *"$access"*) ;; *) postconf -e "smtpd_recipient_restrictions = check_recipient_access $access, $current" ;; esac
current="$(postconf -h transport_maps)"
case "$current" in *"$transport"*) ;; *) postconf -e "transport_maps = $transport${current:+, $current}" ;; esac
