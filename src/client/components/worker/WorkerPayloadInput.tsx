import React from 'react';
import { useTranslation } from '@i18next-toolkit/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LuX } from 'react-icons/lu';
import { useEvent } from '@/hooks/useEvent';

interface PayloadParam {
  key: string;
  value: string;
}

interface WorkerPayloadInputProps {
  params: PayloadParam[];
  onChange: (params: PayloadParam[]) => void;
  className?: string;
}

export const WorkerPayloadInput: React.FC<WorkerPayloadInputProps> = ({
  params,
  onChange,
  className = '',
}) => {
  const { t } = useTranslation();

  // Helper function to remove parameter row
  const removeParamRow = useEvent((index: number) => {
    onChange(params.filter((_, i) => i !== index));
  });

  // Helper function to update parameter
  const updateParam = useEvent(
    (index: number, field: 'key' | 'value', value: string) => {
      const newParams = params.map((param, i) =>
        i === index ? { ...param, [field]: value } : param
      );

      if (index === params.length - 1 && field === 'key' && value.trim()) {
        newParams.push({ key: '', value: '' });
      }
      onChange(newParams);
    }
  );

  return (
    <div className={`space-y-3 ${className}`}>
      <div className="flex items-center">
        <Label className="text-sm font-medium">{t('Payload')}</Label>
      </div>
      <div className="max-h-[200px] space-y-2 overflow-y-auto p-0.5">
        {params.map((param, index) => (
          <div key={index} className="flex items-center space-x-2">
            <Input
              placeholder={t('Key')}
              value={param.key}
              onChange={(e) => updateParam(index, 'key', e.target.value)}
              className="flex-1 text-sm"
            />
            <Input
              placeholder={t('Value')}
              value={param.value}
              onChange={(e) => updateParam(index, 'value', e.target.value)}
              className="flex-1 text-sm"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => removeParamRow(index)}
              className="h-8 w-8 p-0"
              disabled={params.length === 1}
            >
              <LuX className="h-3 w-3" />
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
};

export function getPayloadFromParams(params: PayloadParam[]) {
  const payload: Record<string, string> = {};

  params.forEach((param) => {
    if (param.key && param.key.trim() !== '') {
      payload[param.key] = param.value;
    }
  });

  return payload;
}
