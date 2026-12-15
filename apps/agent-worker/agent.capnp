using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  sockets = [(name = "http", address = "*:8787", http = (), service = "agent")],
  services = [
    (name = "agent", worker = (
      modules = [(name = "agent.js", esModule = embed "agent.js")],
      compatibilityDate = "2026-12-01",
      compatibilityFlags = ["fetch_redirect_error"],
      bindings = [
        (name = "TOKEN", text = embed "token"),
        (name = "CHATS", durableObjectNamespace = "Chat")
      ],
      durableObjectNamespaces = [(className = "Chat", uniqueKey = "sumire-chat-v1", enableSql = true)],
      durableObjectStorage = (localDisk = "state"),
      globalOutbound = "host"
    )),
    (name = "host", external = (address = "sumire:8788", http = ())),
    (name = "state", disk = (path = "/data", writable = true))
  ]
);
