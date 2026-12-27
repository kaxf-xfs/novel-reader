import type React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { InMemorySettingsGateway } from '../../lib/settings/store';
import { loadAiConfig } from '../../lib/ai/config';
import { AiConfigProvider } from '../AiConfigContext';
import { SettingsProvider } from '../SettingsContext';
import { InMemorySettingsGateway as SettingsGw } from '../../lib/settings/store';
import { AiSettingsModal } from '../AiSettingsModal';

function renderModal(testConnection?: React.ComponentProps<typeof AiSettingsModal>['testConnection']) {
  const aiGw = new InMemorySettingsGateway();
  const onClose = jest.fn();
  const utils = render(
    <SettingsProvider gateway={new SettingsGw()}>
      <AiConfigProvider gateway={aiGw}>
        <AiSettingsModal visible onClose={onClose} testConnection={testConnection} />
      </AiConfigProvider>
    </SettingsProvider>,
  );
  return { ...utils, aiGw, onClose };
}

describe('AiSettingsModal', () => {
  it('测试连接：用此刻填着的值（不必先保存）测，并显示结论、回复和详情', async () => {
    const testConnection = jest.fn(async () => ({
      ok: true, title: '连接正常，回答可以逐字显示。', reply: '好', detail: '模型 deepseek-flash · 420 毫秒',
    }));
    const { findByTestId, getByTestId, aiGw } = renderModal(testConnection);
    fireEvent.changeText(await findByTestId('ai-api-key'), 'sk-typed');
    fireEvent.changeText(getByTestId('ai-model'), 'deepseek-flash');
    fireEvent.press(getByTestId('ai-test-connection'));
    const result = await findByTestId('ai-test-result');
    expect(result).toHaveTextContent('连接正常', { exact: false });
    expect(result).toHaveTextContent('模型回复：好', { exact: false });
    expect(result).toHaveTextContent('420 毫秒', { exact: false });
    expect(testConnection).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'sk-typed', model: 'deepseek-flash' }));
    expect((await loadAiConfig(aiGw)).apiKey).toBe(''); // 测试不等于保存
  });

  it('测试连接：地址不是 https 开头时直接说明，不发请求', async () => {
    const testConnection = jest.fn();
    const { findByTestId, getByTestId } = renderModal(testConnection);
    fireEvent.changeText(await findByTestId('ai-base-url'), 'http://192.168.1.2:8000/v1');
    fireEvent.press(getByTestId('ai-test-connection'));
    expect(await findByTestId('ai-test-result')).toHaveTextContent('https://', { exact: false });
    expect(testConnection).not.toHaveBeenCalled();
  });

  it('saves the entered api key + enable to the gateway', async () => {
    const { findByTestId, getByTestId, aiGw } = renderModal();
    fireEvent.changeText(await findByTestId('ai-api-key'), 'sk-abc');
    fireEvent.press(getByTestId('ai-enable'));
    fireEvent.press(getByTestId('ai-save'));
    await waitFor(async () => {
      const c = await loadAiConfig(aiGw);
      expect(c.apiKey).toBe('sk-abc');
      expect(c.enabled).toBe(true);
    });
  });

  // NOTE: the brief's Step 1 sketch called `renderModal({ update })` to inject a
  // jest.fn mock for `update`. This file's `renderModal` (established in the
  // test above) instead wires a real `AiConfigProvider` + in-memory gateway and
  // asserts persisted state via `loadAiConfig(aiGw)`. Following "reuse the
  // existing render helper, don't invent a new pattern," these two tests keep
  // that same real-gateway assertion style rather than adding mock injection.
  it('保存时带上 recapEnabled 与解析后的 recapGapDays', async () => {
    const { findByTestId, getByTestId, aiGw } = renderModal();
    fireEvent.changeText(await findByTestId('ai-recap-gap'), '3');
    fireEvent.press(getByTestId('ai-recap-enable'));
    fireEvent.press(getByTestId('ai-save'));
    await waitFor(async () => {
      const c = await loadAiConfig(aiGw);
      expect(c.recapGapDays).toBe(3);
      expect(c.recapEnabled).toBe(false); // toggled away from the true default
    });
  });

  it('recap 天数空串保存 → 回落 7', async () => {
    const { findByTestId, getByTestId, aiGw } = renderModal();
    fireEvent.changeText(await findByTestId('ai-recap-gap'), '');
    fireEvent.press(getByTestId('ai-save'));
    await waitFor(async () => {
      const c = await loadAiConfig(aiGw);
      expect(c.recapGapDays).toBe(7);
    });
  });

  it('保存时带上 autoSummarize', async () => {
    const { findByTestId, getByTestId, aiGw } = renderModal();
    fireEvent.press(await findByTestId('ai-auto-summarize'));
    fireEvent.press(getByTestId('ai-save'));
    await waitFor(async () => {
      const c = await loadAiConfig(aiGw);
      expect(c.autoSummarize).toBe(true);
    });
  });
});
