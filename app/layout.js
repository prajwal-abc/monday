// Next.js asks for a layout. The screens themselves are the files in public/.
export default function Layout({ children }) {
  return <html lang="en"><body>{children}</body></html>;
}
