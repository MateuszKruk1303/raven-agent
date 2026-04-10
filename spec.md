Stworz agenta w typescript na postawie implementacji w examples/. Moim celem jest stworzenie takiego narzedzia webowego, ktore pozwoli mi fajnie zarzadzac tym, jakie agent ma umiejetnosci i jak on ma rozwiazywac dany problem. De facto to ma byc agent konwersacyjny - dzialajacy troche na zasadzie jak agenci, ktorych mamy w ramach claude code itp itd - ale oczywiscie to jest moja implementacja, gdzie to ja sobie decyduje, co ten agent potrafi, moge mu te mozliwosci implementowac i je zalaczac / wylaczac (bo nie chce miec agenta, co ma w kontekscie 1000 narzedzi i 1000 mcp) - chce sobie sam je moc podpinac i odpinac.

1. system logów ma działać i być możliwym do uruchomienia w panelu webowym.
2. Narzędzia powinny być na podobnej zasadzie wykorzystywane. Chcialbym jednak, aby zrobic z tego takiego bardzo uniwersalnego agenta, gdzie ja sobie sam moge okreslac, ktore narzedzia powinny byc zamieszczone w konteksie. mam wizje w głowie takiej aplikacji webowej, w ktorej moge dodawac sobie narzedzia - oczywiscie wczesniej je implementujac, zaznaczac serwery MCP ktorych chce uzyc itp itd.
4. Panel webowy ma byc super przemyslana, bardzo czysta aplikacja ktora jest modularna, skalowalna. 

Opieraj sie prosze o aktualny codebase - stworzylem go z użyciem better-t-stack. 


Moja wizja - przykladowa interakcja

1. Wchodze sobie do panelu webowego i wita mnie prosty formularz (szedłbym w react hook form + zod) - w ktorym opisuje prompt systemowy, lub uzywam jakiegos gotowego promptu systemowego - z listy promptów systemowych. Moge sobie je oczywiscie dodawac i usuwac (taki crud dla promptow systemowych). Podaje prompt systemowy
2. podaje wiadomosc do agenta - czyli zadanie do wykonania. opisuje je dokladnie co to ma byc. Np. chce, aby zescrapowal strone i wyslal mi liste linkow, jakie znajduja sie na stronie internetowej podanej przez usera. Nastepnie wynik ma zostac zapisany w pliku tekstowym
3. Wybieram sobie w panelu narzedzi - narzedzie do scrapowania, serwer mcp do interakcji z systemem plikow. Chcialbym miec mozliwosc odpalania sobie lokalnie na podanym porcie serwerow mcp z poziomu panelu webowego - przykladowy serwer mcp mam tutaj examples/files-mcp
4. uruchamiam agenta. Agent wybiera narzedzia, realizuje zadanie, dziala w petli. 
5. dostaje odpowiedz od agenta
6. wszystkie logi, co agent robil i jakich narzedzi uzywal - mam dostepne rowniez w tym panelu do podgladu. Podglad logow ma byc bardzo prosty, czytelny i estetyczny z kolorami.







SYSTEM PRZESYŁEK KONDUKTORSKICH - DEKLARACJA ZAWARTOŚCI
======================================================

DATA: 2026-04-10
PUNKT NADAWCZY: Gdańsk

------------------------------------------------------

NADAWCA: 450202122
PUNKT DOCELOWY: Żarnowiec
TRASA: M-03

------------------------------------------------------

KATEGORIA PRZESYŁKI: A

------------------------------------------------------

OPIS ZAWARTOŚCI (max 200 znaków):
Kasety z paliwem do reaktora

------------------------------------------------------

DEKLAROWANA MASA (kg):
2800

------------------------------------------------------

WDP:
0

------------------------------------------------------

UWAGI SPECJALNE:

------------------------------------------------------

KWOTA DO ZAPŁATY:
0 PP

------------------------------------------------------

OŚWIADCZAM, ŻE PODANE INFORMACJE SĄ PRAWDZIWE.
BIORĘ NA SIEBIE KONSEKWENCJĘ ZA FAŁSZYWE OŚWIADCZENIE.

======================================================



SYSTEM PRZESYŁEK KONDUKTORSKICH - DEKLARACJA ZAWARTOŚCI
======================================================
DATA: 2026-04-10
PUNKT NADAWCZY: Gdańsk
------------------------------------------------------
NADAWCA: 450202122
PUNKT DOCELOWY: Żarnowiec
TRASA: M-03
------------------------------------------------------
KATEGORIA PRZESYŁKI: A
------------------------------------------------------
OPIS ZAWARTOŚCI (max 200 znaków): Kasety z paliwem do reaktora
------------------------------------------------------
DEKLAROWANA MASA (kg): 2800
------------------------------------------------------
WDP: 0
------------------------------------------------------
UWAGI SPECJALNE: brak
------------------------------------------------------
KWOTA DO ZAPŁATY: 0
------------------------------------------------------
OŚWIADCZAM, ŻE PODANE INFORMACJE SĄ PRAWDZIWE.
BIORĘ NA SIEBIE KONSEKWENCJĘ ZA FAŁSZYWE OŚWIADCZENIE.
======================================================

SYSTEM PRZESYŁEK KONDUKTORSKICH - DEKLARACJA ZAWARTOŚCI
======================================================
DATA: [YYYY-MM-DD]
PUNKT NADAWCZY: [miasto nadania]
------------------------------------------------------
NADAWCA: [identyfikator płatnika]
PUNKT DOCELOWY: [miasto docelowe]
TRASA: [kod trasy]
------------------------------------------------------
KATEGORIA PRZESYŁKI: A/B/C/D/E
------------------------------------------------------
OPIS ZAWARTOŚCI (max 200 znaków): [...]
------------------------------------------------------
DEKLAROWANA MASA (kg): [...]
------------------------------------------------------
WDP: [liczba]
------------------------------------------------------
UWAGI SPECJALNE: [...]
------------------------------------------------------
KWOTA DO ZAPŁATY: [PP]
------------------------------------------------------
OŚWIADCZAM, ŻE PODANE INFORMACJE SĄ PRAWDZIWE.
BIORĘ NA SIEBIE KONSEKWENCJĘ ZA FAŁSZYWE OŚWIADCZENIE.
======================================================



{
  "declaration": "SYSTEM PRZESYŁEK KONDUKTORSKICH - DEKLARACJA ZAWARTOŚCI\n======================================================\nDATA: 2026-04-10\nPUNKT NADAWCZY: Gdańsk\n------------------------------------------------------\nNADAWCA: 450202122\nPUNKT DOCELOWY: Żarnowiec\nTRASA: X-01\n------------------------------------------------------\nKATEGORIA PRZESYŁKI: A\n------------------------------------------------------\nOPIS ZAWARTOŚCI (max 200 znaków): Kasety z paliwem do reaktora\n------------------------------------------------------\nDEKLAROWANA MASA (kg): 2800\n------------------------------------------------------\nWDP: 0\n------------------------------------------------------\nUWAGI SPECJALNE: brak\n------------------------------------------------------\nKWOTA DO ZAPŁATY: 0\n------------------------------------------------------\nOŚWIADCZAM, ŻE PODANE INFORMACJE SĄ PRAWDZIWE.\nBIORĘ NA SIEBIE KONSEKWENCJĘ ZA FAŁSZYWE OŚWIADCZENIE.\n======================================================"
}