/**
 * 键盘是不是弹着。底部的按钮区、输入栏据此收掉为 Home 条留的那截空白
 * （键盘起来之后那截空白只会把内容顶高）。做法和问书面板一样。
 */
import { useEffect, useState } from 'react';
import { Keyboard, Platform } from 'react-native';

export function useKeyboardUp(): boolean {
  const [up, setUp] = useState(false);
  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const a = Keyboard.addListener(showEvent, () => setUp(true));
    const b = Keyboard.addListener(hideEvent, () => setUp(false));
    return () => {
      a.remove();
      b.remove();
    };
  }, []);
  return up;
}
