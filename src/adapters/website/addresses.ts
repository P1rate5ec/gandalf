import { BlockList, isIP } from "node:net";

/*
 * Which IP addresses the website import may connect to (D-164): the public internet only. Every
 * private, loopback, link-local, shared (CGNAT), multicast, reserved, documentation and benchmark
 * range is refused, and so are the IPv6 forms that carry an IPv4 address inside them (mapped,
 * NAT64, 6to4, Teredo), since what they reach cannot be told from here. IPv6 outside 2000::/3 is
 * refused whole. Fail closed: anything that does not parse as an address is refused.
 */

const V4_BLOCKED: ReadonlyArray<readonly [string, number]> = [
	["0.0.0.0", 8],
	["10.0.0.0", 8],
	["100.64.0.0", 10],
	["127.0.0.0", 8],
	["169.254.0.0", 16],
	["172.16.0.0", 12],
	["192.0.0.0", 24],
	["192.0.2.0", 24],
	["192.31.196.0", 24],
	["192.52.193.0", 24],
	["192.88.99.0", 24],
	["192.168.0.0", 16],
	["192.175.48.0", 24],
	["198.18.0.0", 15],
	["198.51.100.0", 24],
	["203.0.113.0", 24],
	["224.0.0.0", 4],
	["240.0.0.0", 4],
];

const V6_BLOCKED: ReadonlyArray<readonly [string, number]> = [
	["::ffff:0:0", 96],
	["64:ff9b::", 96],
	["64:ff9b:1::", 48],
	["100::", 64],
	["2001::", 23],
	["2001:db8::", 32],
	["2002::", 16],
	["3fff::", 20],
	["5f00::", 16],
];

// Two lists: Node matches an IPv4 address against an IPv6 rule for ::ffff:0:0/96 too.
const blockedV4 = new BlockList();
for (const [net, prefix] of V4_BLOCKED)
	blockedV4.addSubnet(net, prefix, "ipv4");
const blockedV6 = new BlockList();
for (const [net, prefix] of V6_BLOCKED)
	blockedV6.addSubnet(net, prefix, "ipv6");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");

/** True only for an address on the public internet. */
export function publicAddress(address: string): boolean {
	const family = isIP(address);
	if (family === 4) return !blockedV4.check(address, "ipv4");
	if (family === 6) {
		// A zone (fe80::1%eth0) is local by definition.
		if (address.includes("%")) return false;
		return globalV6.check(address, "ipv6") && !blockedV6.check(address, "ipv6");
	}
	return false;
}
