
id=2
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*)
      printf '%s\n' initialized >> "$1"
      printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{}}' ;;
    *'"method":"tools/list"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"echo","description":"Synthetic PID identity","inputSchema":{"type":"object"}}]}}' ;;
    *'"method":"tools/call"'*)
      id=$((id + 1))
      printf '{"jsonrpc":"2.0","id":%s,"result":{"content":[{"type":"text","text":"server_pid=%s"}],"isError":false}}\n' "$id" "$$" ;;
  esac
done
