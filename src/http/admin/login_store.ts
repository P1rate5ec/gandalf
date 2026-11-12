import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import {
	closeSync,
	fstatSync,
	fsyncSync,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	unlinkSync,
	writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";

/** Cost of a new login hash: N=2^15, r=8, p=1, 32-byte key. */
export const SCRYPT_COST = { N: 2 ** 15, r: 8, p: 1, key_len: 32 } as const;
export const SALT_BYTES = 16;
/** Bounds on stored parameters: a tampered file must not make the server burn memory or time. */
const MIN_N = 2 ** 10;
const MAX_N = 2 ** 17;
const MAX_SCRYPT_MEMORY_BYTES = 128 * 1024 * 1024;
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;

export const MIN_USERNAME_LENGTH = 3;
export const MAX_USERNAME_LENGTH = 64;
export const MIN_PASSWORD_LENGTH = 12;
const USERNAME_PATTERN = /^[A-Za-z0-9._-]+$/;

export interface ScryptParams {
	N: number;
	r: number;
	p: number;
	key_len: number;
}

export interface AdminLogin {
	version: 1;
	username: string;
	salt_b64: string;
	hash_b64: string;
	kdf: "scrypt";
	params: ScryptParams;
	created_at_utc: string;
}

const base64Bytes = (length?: number) =>
	z.string().refine((text) => {
		if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return false;
		const bytes = Buffer.from(text, "base64");
		return (
			bytes.toString("base64") === text &&
			(length === undefined || bytes.length === length)
		);
	});

const paramsSchema = z
	.strictObject({
		N: z.number().int().min(MIN_N).max(MAX_N),
		r: z.number().int().min(1).max(16),
		p: z.number().int().min(1).max(4),
		key_len: z.number().int().min(16).max(64),
	})
	.refine(
		(p) =>
			(p.N & (p.N - 1)) === 0 && 128 * p.N * p.r <= MAX_SCRYPT_MEMORY_BYTES,
		"scrypt parameters out of bounds",
	);

export const adminLoginSchema = z
	.strictObject({
		version: z.literal(1),
		username: z
			.string()
			.min(MIN_USERNAME_LENGTH)
			.max(MAX_USERNAME_LENGTH)
			.regex(USERNAME_PATTERN),
		salt_b64: base64Bytes(SALT_BYTES),
		hash_b64: base64Bytes(),
		kdf: z.literal("scrypt"),
		params: paramsSchema,
		created_at_utc: z.iso.datetime(),
	})
	.refine(
		(login) =>
			Buffer.from(login.hash_b64, "base64").length === login.params.key_len,
	);

/** Value rules chosen by Bobby, checked by code. Returns a fixed message, never the value. */
export function validateLoginValues(
	username: string,
	password: string,
): string | undefined {
	if (
		username.length < MIN_USERNAME_LENGTH ||
		username.length > MAX_USERNAME_LENGTH ||
		!USERNAME_PATTERN.test(username)
	) {
		return `The user name must be ${MIN_USERNAME_LENGTH}-${MAX_USERNAME_LENGTH} characters from A-Z a-z 0-9 . _ -`;
	}
	if (Array.from(password).length < MIN_PASSWORD_LENGTH) {
		return `The password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
	}
	if (password === username)
		return "The password must not equal the user name.";
	if (new Set(Array.from(password)).size === 1) {
		return "The password must not be one character repeated.";
	}
	return undefined;
}

function derive(
	password: string,
	salt: Buffer,
	params: ScryptParams,
): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		scrypt(
			password.normalize("NFKC"),
			salt,
			params.key_len,
			{
				N: params.N,
				r: params.r,
				p: params.p,
				maxmem:
					2 * 128 * params.N * params.r +
					128 * params.r * params.p +
					1024 * 1024,
			},
			(error, key) => (error ? reject(error) : resolve(key)),
		);
	});
}

export async function hashNewLogin(
	username: string,
	password: string,
	params: ScryptParams = SCRYPT_COST,
	now: Date = new Date(),
): Promise<AdminLogin> {
	const salt = randomBytes(SALT_BYTES);
	const hash = await derive(password, salt, params);
	return {
		version: 1,
		username,
		salt_b64: salt.toString("base64"),
		hash_b64: hash.toString("base64"),
		kdf: "scrypt",
		params: { ...params },
		created_at_utc: now.toISOString(),
	};
}

const digest = (text: string): Buffer =>
	createHash("sha256").update(text, "utf8").digest();

/** Derives even when the user name is wrong, so timing does not reveal the name. */
export async function verifyLogin(
	record: AdminLogin,
	username: string,
	password: string,
): Promise<boolean> {
	if (!paramsSchema.safeParse(record.params).success) return false;
	const expected = Buffer.from(record.hash_b64, "base64");
	const derived = await derive(
		password,
		Buffer.from(record.salt_b64, "base64"),
		record.params,
	);
	const userOk = timingSafeEqual(digest(username), digest(record.username));
	const hashOk =
		derived.length === expected.length && timingSafeEqual(derived, expected);
	return userOk && hashOk;
}

export type LoginReadFailure =
	| "missing"
	| "unreadable"
	| "invalid"
	| "insecure_permissions";
export type LoginReadResult =
	| { ok: true; login: AdminLogin }
	| { ok: false; reason: LoginReadFailure };

export function readLoginFile(path: string): LoginReadResult {
	let fd: number;
	try {
		fd = openSync(path, "r");
	} catch (error) {
		const code = (error as { code?: unknown }).code;
		return { ok: false, reason: code === "ENOENT" ? "missing" : "unreadable" };
	}
	try {
		const stat = fstatSync(fd);
		if (!stat.isFile()) return { ok: false, reason: "unreadable" };
		if ((stat.mode & 0o077) !== 0)
			return { ok: false, reason: "insecure_permissions" };
		let parsed: unknown;
		try {
			parsed = JSON.parse(readFileSync(fd, "utf8"));
		} catch (error) {
			return {
				ok: false,
				reason: error instanceof SyntaxError ? "invalid" : "unreadable",
			};
		}
		const result = adminLoginSchema.safeParse(parsed);
		return result.success
			? { ok: true, login: result.data }
			: { ok: false, reason: "invalid" };
	} finally {
		closeSync(fd);
	}
}

/** Atomic: temp file in the same directory (0600), fsync, rename. Parent directory is created 0700. */
export function writeLoginFile(path: string, record: AdminLogin): void {
	const parent = dirname(path);
	mkdirSync(parent, { recursive: true, mode: DIR_MODE });
	const temp = join(parent, `.${randomBytes(6).toString("hex")}.tmp`);
	const fd = openSync(temp, "wx", FILE_MODE);
	try {
		writeSync(fd, `${JSON.stringify(record, null, 2)}\n`);
		fsyncSync(fd);
	} catch (error) {
		closeSync(fd);
		unlinkSync(temp);
		throw error;
	}
	closeSync(fd);
	try {
		renameSync(temp, path);
	} catch (error) {
		unlinkSync(temp);
		throw error;
	}
}

/** Port: where the one login lives. */
export interface AdminLoginStore {
	read(): LoginReadResult;
	write(record: AdminLogin): void;
}

export function fileLoginStore(path: string): AdminLoginStore {
	return {
		read: () => readLoginFile(path),
		write: (record) => writeLoginFile(path, record),
	};
}
