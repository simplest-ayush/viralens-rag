'use client';

import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { ChatView } from '@/components/chat/chat-view';
import { useConversations } from '@/hooks/use-conversations';

function NewChat() {
  const params = useSearchParams();
  const { chatNonce } = useConversations();
  // The nonce changes whenever "New chat" is pressed, which resets the view even
  // though the route (and therefore the page component) stays the same.
  return <ChatView key={chatNonce} initialQuestion={params.get('q') ?? undefined} initialDocumentId={params.get('doc') ?? undefined} />;
}

export default function NewChatPage() {
  return (
    <Suspense fallback={null}>
      <NewChat />
    </Suspense>
  );
}
