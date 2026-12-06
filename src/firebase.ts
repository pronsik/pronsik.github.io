import { initializeApp } from "firebase/app";
import { getAuth, signInAnonymously } from "firebase/auth";
import { getDatabase } from "firebase/database";

// Вставь сюда значения из Firebase Console → Project settings → Your apps.
// Не вставляй сюда приватные ключи сервисного аккаунта.
const firebaseConfig = {
  apiKey: "AIzaSyADCzna-77bSvwF4zTKtjyGLp9xw5WAO7A",
  authDomain: "pronsik-xo.firebaseapp.com",
  databaseURL: "https://pronsik-xo-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: "pronsik-xo",
  storageBucket: "pronsik-xo.firebasestorage.app",
  messagingSenderId: "647651906228",
  appId: "1:647651906228:web:42b27e288de39ef271fde1"
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getDatabase(app);

export async function ensureSignedIn(): Promise<string> {
  if (auth.currentUser) return auth.currentUser.uid;
  const result = await signInAnonymously(auth);
  return result.user.uid;
}
