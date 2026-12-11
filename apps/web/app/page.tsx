import { redirect } from 'next/navigation';

// The middleware normally handles "/" already; this is the fallback.
export default function Home() {
  redirect('/dashboard');
}
