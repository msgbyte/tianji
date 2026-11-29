import { useNavigate } from '@tanstack/react-router';
import { Empty } from 'antd';
import React from 'react';
import { Button } from './ui/button';
import { LuPlus } from 'react-icons/lu';
import { CommonWrapper } from './CommonWrapper';
import { CommonHeader } from './CommonHeader';
import { DelayRender } from './DelayRender';

interface CommonPageEmptyProps {
  title?: string;
  text: string;
  buttonText: string;
  buttonUrl: string;
}
export const CommonPageEmpty: React.FC<CommonPageEmptyProps> = React.memo(
  (props) => {
    const navigate = useNavigate();

    return (
      <CommonWrapper header={<CommonHeader title={props.title ?? ''} />}>
        <DelayRender>
          <Empty
            className="mx-5 my-8 rounded-lg border border-dashed px-4 py-12"
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <div className="py-2">
                <div className="text-muted-foreground mb-5 text-sm">
                  {props.text}
                </div>
                <Button
                  Icon={LuPlus}
                  onClick={() =>
                    navigate({
                      to: props.buttonUrl,
                    })
                  }
                >
                  {props.buttonText}
                </Button>
              </div>
            }
          />
        </DelayRender>
      </CommonWrapper>
    );
  }
);
CommonPageEmpty.displayName = 'CommonPageEmpty';
