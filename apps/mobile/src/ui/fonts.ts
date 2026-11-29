import { useFonts } from 'expo-font';
import Feather from '@expo/vector-icons/Feather';
import { Lato_400Regular } from '@expo-google-fonts/lato/400Regular';
import { Lato_400Regular_Italic } from '@expo-google-fonts/lato/400Regular_Italic';
import { Lato_700Bold } from '@expo-google-fonts/lato/700Bold';
import { Lato_700Bold_Italic } from '@expo-google-fonts/lato/700Bold_Italic';
import { Lato_900Black } from '@expo-google-fonts/lato/900Black';
import { Lato_900Black_Italic } from '@expo-google-fonts/lato/900Black_Italic';

/** Bundled Lato faces + the icon font (no runtime CDN). Returns true once usable. */
export function useAppFonts() {
  const [loaded, error] = useFonts({
    Lato_400Regular,
    Lato_400Regular_Italic,
    Lato_700Bold,
    Lato_700Bold_Italic,
    Lato_900Black,
    Lato_900Black_Italic,
    ...Feather.font,
  });
  return loaded || !!error;
}
