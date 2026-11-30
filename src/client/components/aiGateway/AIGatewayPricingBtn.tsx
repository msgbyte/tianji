import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@i18next-toolkit/react';
import { LuDollarSign } from 'react-icons/lu';
import { AIGatewayPricingModal } from './AIGatewayPricingModal';

export interface AIGatewayPricingBtnProps {
  onClick?: () => void;
}

export const AIGatewayPricingBtn: React.FC<AIGatewayPricingBtnProps> =
  React.memo(({ onClick }) => {
    const { t } = useTranslation();
    const [isModalOpen, setIsModalOpen] = useState(false);

    return (
      <>
        <Button
          type="button"
          size="icon"
          variant="outline"
          Icon={LuDollarSign}
          onClick={onClick ?? (() => setIsModalOpen(true))}
          title={t('View Model Pricing')}
          aria-label={t('View Model Pricing')}
        />

        {!onClick && (
          <AIGatewayPricingModal
            isOpen={isModalOpen}
            onClose={() => setIsModalOpen(false)}
          />
        )}
      </>
    );
  });

AIGatewayPricingBtn.displayName = 'AIGatewayPricingBtn';
