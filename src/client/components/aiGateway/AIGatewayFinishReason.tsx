import { Badge } from '@/components/ui/badge';

interface AIGatewayFinishReasonProps {
  finishReason: string;
}

export function AIGatewayFinishReason({
  finishReason,
}: AIGatewayFinishReasonProps) {
  if (finishReason === 'content_filter') {
    return <Badge variant="destructive">{finishReason}</Badge>;
  }

  if (finishReason === 'length') {
    return (
      <Badge className="border-transparent bg-amber-500 text-white hover:bg-amber-600">
        {finishReason}
      </Badge>
    );
  }

  return <Badge variant="secondary">{finishReason}</Badge>;
}
