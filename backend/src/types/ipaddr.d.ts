declare module 'ipaddr.js' {
    export function isValid(value: string): boolean;
    export function process(value: string): { range(): string };
}
