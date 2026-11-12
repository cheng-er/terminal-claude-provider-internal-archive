# DS-2b scenario map

Final suite: `node --test --test-timeout=45000 tests/m6-mcp-tls-listener.test.mjs`
Final log: `05-green-final.log`, exit 0, 18 tests, 18 pass, 0 fail, 0 skipped.

| Scenario | Test name | Evidence focus |
|---|---|---|
| L1 normal independent HTTPS | `L1 real HTTPS host forwards through the fixed C transport to a real loopback upstream` | trusted test CA + IP SAN, real `https` request, real fixed C transport, real loopback upstream, original RPC response, TLS/socket facts, C SHA256 |
| L1 TLS floor | `L1 minimum TLS1.2 is negotiated and TLS1.1 is rejected` | TLSv1.2 negotiated; TLSv1.1 client rejected; handler count unchanged |
| L2 plain HTTP | `L2 plain HTTP, wrong CA, wrong IP SAN and a same-port impostor never reach the handler` | plain HTTP, wrong CA, wrong IP SAN, same-port rogue server with independent wrong CA; handler 0 |
| L3 authority/origin | `L3 host, origin, forwarded headers and path checks run before the handler; MCP methods and body pass intact` | wrong/duplicate Host, cross/duplicate Origin, forwarded spoof, raw encoded paths, absolute-form; handler/body 0 |
| L3 pass-through | same test | GET/POST/DELETE reach handler; POST body unchanged; valid own Origin allowed; forwarded headers ignored |
| L4 bind conflict | `L4 EADDRINUSE preserves the original error, calls no callback and does not fall back` | blocker stays listening; start rejects original `EADDRINUSE`; callback 0; no fallback; same port reusable afterwards |
| L4 invalid input | `L4 rejects invalid config and TLS material without listening` | port 0/out-of-range/non-integer/string, missing handler/callback/tls, empty/partial/invalid/encrypted key; extra tls fields ignored |
| L5 close gate | `L5 close gate rejects a new request on an active keepalive connection and waits for onUnavailable settlement` | close pending on latch; new connection refused; new request on active connection gets 503 without handler call; release order |
| L5 idle keepalive | `L5 stopAccepting leaves an idle keepalive connection able to receive only a 503` | completed keepalive request leaves socket idle; stopAccepting keeps it for a 503; handler count unchanged; close still pending on latch |
| L5 real C settlement | `L5 real C close remains pending until the original settlement is released` | fixed C long SSE; transport.close pending on unknown latch; close pending; release settlement; close resolves |
| L6 startup + cleanup | `L6 startup failure preserves the main error when cleanup also fails` | injected non-listening close callback error; start still rejects original `EADDRINUSE`; callback 0 |
| L6 onUnavailable EIO | `L6 synchronous EIO still closes sockets/listener and rejects with the original error` | original `EIO`; socket closed; port rebindable |
| L6 string/undefined | `L6 string and undefined onUnavailable failures are preserved` | non-Error rejection identity preserved |
| L6 C settlement failure | `L6 real C settlement failure is not swallowed and the listener still closes` | fixed C `MCP_SETTLEMENT_FAILED` propagates; listener still closes and port rebinds |
| L6 single callback | `L6 repeated close and stopAccepting share one callback; a concurrent server error is observable` | same close Promise; one callback; runtime error observable through close rejection |
| L6 runtime error | `L6 a server runtime error without an earlier close still calls onUnavailable once` | `server-error` reason once; later close rejects runtime failure |
| L7 handler failures | `L7 handler false, throw and throw-after-headers produce finite sanitized responses` | 404 empty, 500 empty, post-header destroy, no secret echo, no unhandled rejection |
| L7 client disconnect | `L7 a client disconnect leaves no unhandled rejection and the listener stays usable` | early disconnect; listener still serves next request |
| L8 import side effects | `L8 import has no listener side effect and the fixed C bytes are unchanged` | child import exits 0; no store/coordinator/guard import; fixed C SHA256; frozen API keys |
