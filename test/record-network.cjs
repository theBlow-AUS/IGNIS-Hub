// Preloaded into the Hub process under test: reports every address it tries to reach.
const net = require("node:net");
const dns = require("node:dns");
const report = (value) => process.send?.({ contacted: String(value) });
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  report(typeof first === "object" ? `${first.host ?? "localhost"}:${first.port ?? first.path}` : `${args[1] ?? "localhost"}:${first}`);
  return connect.apply(this, args);
};
const lookup = dns.lookup;
dns.lookup = function (name, ...rest) { report(`dns:${name}`); return lookup.call(this, name, ...rest); };
