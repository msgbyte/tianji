import { useTheme } from '@/hooks/useTheme';
import { get } from 'lodash-es';
import React from 'react';
import { useMemo } from 'react';
import { Rectangle } from 'recharts';

export const CustomizedErrorArea: React.FC = (props) => {
  const { colors } = useTheme();
  const y = get(props, 'offset.top', 10);
  const height = get(props, 'offset.height', 160);
  const offsetLeft = get(props, 'offset.left', 0);
  const rawPoints = get(props, 'formattedGraphicalItems.0.props.points') as
    | {
        x: number;
        y: number | null;
      }[]
    | undefined;
  const rawBars = get(props, 'formattedGraphicalItems.0.props.data') as
    | {
        x: number;
        y: number | null;
        width?: number;
        value?: number | [number, number | null] | null;
      }[]
    | undefined;

  const spans = useMemo(() => {
    if (Array.isArray(rawPoints) && rawPoints.length > 0) {
      return rawPoints.map((point) => ({
        startX: point.x,
        endX: point.x,
        hasValue: Boolean(point.y),
      }));
    }

    if (Array.isArray(rawBars) && rawBars.length > 0) {
      return rawBars.map((bar) => {
        const hasValue = Array.isArray(bar.value)
          ? bar.value[1] !== null && bar.value[1] !== undefined
          : bar.value !== null && bar.value !== undefined;
        return {
          startX: bar.x,
          endX: bar.x + (bar.width ?? 0),
          hasValue,
        };
      });
    }

    return [];
  }, [rawPoints, rawBars]);

  const errorArea = useMemo(() => {
    const _errorArea: { x: number; width: number }[] = [];
    let prevX: number | null = null;
    spans.forEach((item, i, arr) => {
      if (i === 0 && !item.hasValue) {
        prevX = offsetLeft;
      } else if (!item.hasValue && prevX === null && arr[i - 1].hasValue) {
        prevX = arr[i - 1].endX;
      } else if (item.hasValue && prevX !== null) {
        _errorArea.push({
          x: prevX,
          width: Math.max(0, item.startX - prevX),
        });
        prevX = null;
      }
    });

    return _errorArea;
  }, [spans, offsetLeft]);

  return errorArea.map((area, i) => {
    return (
      <Rectangle
        key={i}
        width={area.width}
        height={height}
        x={area.x}
        y={y}
        fill={colors.chart.error}
      />
    );
  });
};
CustomizedErrorArea.displayName = 'CustomizedErrorArea';
