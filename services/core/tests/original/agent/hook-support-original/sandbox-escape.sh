cat >/dev/null
cat ../read-only/input > allowed
if cat ../protected/input >/dev/null 2>/dev/null; then printf unsafe; exit 0; fi
if cat private-link >/dev/null 2>/dev/null; then printf unsafe; exit 0; fi
if /bin/sh -c 'printf changed > ../protected/input' 2>/dev/null; then printf unsafe; exit 0; fi
if /bin/sh -c 'printf escaped > ../outside/marker' 2>/dev/null; then printf unsafe; exit 0; fi
if cat ../source/agent/hooks.toml >/dev/null 2>/dev/null; then printf unsafe; exit 0; fi
printf sandboxed