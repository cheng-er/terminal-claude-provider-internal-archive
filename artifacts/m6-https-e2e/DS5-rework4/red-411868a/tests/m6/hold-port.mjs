// Test-only listener used to occupy the HTTPS port before the isolated daemon
// starts, proving MCP degradation without touching the terminal path.
import net from 'node:net';
const port=Number(process.argv[2]);
if(!Number.isSafeInteger(port)||port<1||port>65535)throw Error('Invalid port');
const server=net.createServer(socket=>socket.destroy());
server.once('error',error=>{console.error(error.code??'HOLD_PORT_FAILED');process.exitCode=1;});
server.listen(port,'127.0.0.1',()=>{console.log('holding '+port);});
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>server.close(()=>process.exit(0)));
