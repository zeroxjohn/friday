// kernel_bridge.py, kept as a string so the build needs no copy step: main writes it to userData before it starts a
// kernel. friday ships no native ZMQ, so this script runs in the board's env, starts ipykernel with jupyter_client (a
// dependency of ipykernel) and relays real Jupyter messages as JSON lines. Main never parses Python state.
//
// stdin, one JSON object per line:  {id, op: execute|complete|inspect|interrupt|restart|shutdown, code?, cursor?}
// stdout, one JSON object per line: {ev: ready|sent|ack|iopub|shell|dead|fatal|bad, ...}
export const BRIDGE_PY = String.raw`
import json, os, queue, signal, sys, threading, time

out_lock = threading.Lock()

def emit(obj):
    line = json.dumps(obj, default=str)
    with out_lock:
        sys.stdout.write(line + '\n')
        sys.stdout.flush()

try:
    import zmq
    from jupyter_client import KernelManager
except Exception as e:
    emit({'ev': 'fatal', 'error': 'jupyter_client is missing: %s' % e})
    sys.exit(1)

cmds = queue.Queue()

def read_stdin():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            cmds.put(json.loads(line))
        except Exception as e:
            emit({'ev': 'bad', 'error': str(e)})
    cmds.put({'op': 'shutdown'})

def term(*_):
    raise SystemExit(0)

def main():
    signal.signal(signal.SIGTERM, term)
    km = KernelManager(kernel_name='python3')
    # matplotlib as in a notebook on a Mac: inline, retina PNGs (drawn at 2x, shown at 1x through their metadata), and
    # animations as JavaScript players. A cell's own %config still wins.
    km.start_kernel(extra_arguments=[
        '--InlineBackend.figure_formats=retina',
        "--InlineBackend.rc={'animation.html': 'jshtml'}",
    ])
    kc = km.client()
    kc.start_channels()
    try:
        try:
            kc.wait_for_ready(timeout=90)
        except RuntimeError as e:
            emit({'ev': 'fatal', 'error': str(e)})
            return
        pid = getattr(getattr(km, 'provisioner', None), 'pid', None)
        emit({'ev': 'ready', 'pid': pid})
        threading.Thread(target=read_stdin, daemon=True).start()
        poller = zmq.Poller()
        channels = {kc.iopub_channel.socket: ('iopub', kc.iopub_channel), kc.shell_channel.socket: ('shell', kc.shell_channel)}
        for s in channels:
            poller.register(s, zmq.POLLIN)
        checked = time.monotonic()
        while True:
            while True:
                try:
                    c = cmds.get_nowait()
                except queue.Empty:
                    break
                op = c.get('op')
                if op == 'execute':
                    emit({'ev': 'sent', 'id': c.get('id'), 'msg_id': kc.execute(c.get('code', ''), allow_stdin=False)})
                elif op == 'complete':
                    emit({'ev': 'sent', 'id': c.get('id'), 'msg_id': kc.complete(c.get('code', ''), c.get('cursor'))})
                elif op == 'inspect':
                    emit({'ev': 'sent', 'id': c.get('id'), 'msg_id': kc.inspect(c.get('code', ''), c.get('cursor'), detail_level=0)})
                elif op == 'interrupt':
                    km.interrupt_kernel()
                    emit({'ev': 'ack', 'id': c.get('id')})
                elif op == 'restart':
                    km.restart_kernel(now=True)
                    kc.wait_for_ready(timeout=90)
                    emit({'ev': 'ack', 'id': c.get('id')})
                elif op == 'shutdown':
                    return
                else:
                    emit({'ev': 'bad', 'id': c.get('id'), 'error': 'unknown op %r' % op})
            for sock, _ in poller.poll(20):
                name, ch = channels[sock]
                while ch.msg_ready():
                    m = ch.get_msg(timeout=0)
                    emit({'ev': name, 'type': m['msg_type'], 'parent': (m.get('parent_header') or {}).get('msg_id'), 'content': m['content']})
            if time.monotonic() - checked > 1:
                checked = time.monotonic()
                if not km.is_alive():
                    emit({'ev': 'dead'})
                    return
    finally:
        try:
            kc.stop_channels()
        except Exception:
            pass
        try:
            km.shutdown_kernel(now=True)
        except Exception:
            pass

main()
`
