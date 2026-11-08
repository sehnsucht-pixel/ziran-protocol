// Vite's "?raw" imports: a file's text, fixed at build (transmuteart.ts).
declare module "*?raw" {
  const text: string;
  export default text;
}
