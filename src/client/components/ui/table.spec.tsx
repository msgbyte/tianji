import React from 'react';
import { createPortal } from 'react-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Table, TableBody, TableCell, TableRow } from './table';

describe('TableRow navigation', () => {
  it('opens from a cell or row while leaving inline controls independent', () => {
    const open = vi.fn();
    const edit = vi.fn();
    render(
      <Table>
        <TableBody>
          <TableRow onClick={open}>
            <TableCell>Resource</TableCell>
            <TableCell>
              <button onClick={edit}>
                <span>Edit</span>
              </button>
              <label>
                <input type="checkbox" /> Select
              </label>
              <span onClick={(event) => event.preventDefault()}>Cancel</span>
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
    );
    fireEvent.click(screen.getByText('Edit'));
    fireEvent.click(screen.getByText('Select'));
    fireEvent.click(screen.getByText('Cancel'));
    expect(edit).toHaveBeenCalledOnce();
    expect(screen.getByRole('checkbox')).toBeChecked();
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('cell', { name: 'Resource' }));
    fireEvent.click(screen.getByRole('row'));
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('ignores clicks from a dialog rendered in a portal inside the row', () => {
    const open = vi.fn();
    render(
      <Table>
        <TableBody>
          <TableRow onClick={open}>
            <TableCell>
              Resource
              {createPortal(
                <div role="dialog">Dialog content</div>,
                document.body
              )}
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
    );
    fireEvent.click(screen.getByRole('dialog'));
    expect(open).not.toHaveBeenCalled();
  });
});
