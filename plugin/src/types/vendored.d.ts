/**
 * Vendored plugin files are inlined by esbuild's `text` loader, so each import
 * resolves to a string at build time.
 */
declare module "*.vendored" {
	const content: string;
	export default content;
}
