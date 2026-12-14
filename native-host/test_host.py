#!/usr/bin/env python3

import json
import os
import socket
import sys
import tempfile


IS_WINDOWS = os.name == "nt"
SOCKET_PATH = os.path.join(tempfile.gettempdir(), "nm_tab_switcher.sock")
TCP_ADDR = ("127.0.0.1", int(os.environ.get("NM_TAB_SWITCHER_PORT", "47613")))
WHERE = f"{TCP_ADDR[0]}:{TCP_ADDR[1]}" if IS_WINDOWS else SOCKET_PATH


def open_client():
    if IS_WINDOWS:
        return socket.socket(socket.AF_INET, socket.SOCK_STREAM), TCP_ADDR
    return socket.socket(socket.AF_UNIX, socket.SOCK_STREAM), SOCKET_PATH


def main():
    command = {
        "command": "next_tab"
    }

    try:
        sock, addr = open_client()
        with sock:
            sock.settimeout(5)
            sock.connect(addr)

            payload = json.dumps(command).encode("utf-8")
            sock.sendall(payload)

            response = sock.recv(65536)

        print(f"Sent command:    {json.dumps(command)}")
        print(f"Received response: {response.decode('utf-8')}")

    except FileNotFoundError:
        print(f"ERROR: socket not found: {WHERE}")
        print("Is Tabs turned on in TestBor Inspector?")
        sys.exit(1)

    except ConnectionRefusedError:
        print(f"ERROR: connection refused: {WHERE}")
        print("Is Tabs turned on in TestBor Inspector?")
        sys.exit(1)

    except TimeoutError:
        print("ERROR: timed out waiting for response")
        sys.exit(1)

    except Exception as exc:
        print(f"ERROR: {exc}")
        sys.exit(1)


if __name__ == "__main__":
    main()
