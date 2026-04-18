## Zadanie

Twoim zadaniem jest doprowadzenie robota transportującego urządzenie chłodzące w pobliże reaktora.

Do sterowania robotem służy specjalnie przygotowane API, które przyjmuje polecenia: `start`, `reset`, `left`, `wait` oraz `right`. Możesz wysłać tylko jedno polecenie jednocześnie.

Zadanie uznajemy za zaliczone, jeśli robot przejdzie przez całą mapę, nie będąc przy tym zgniecionym przez elementy reaktora. Bloczki reaktora poruszają się w górę i w dół, a status ich aktualnego kierunku, podobnie jak ich pozycja są zwracane przez API.

Napisz aplikację, która na podstawie aktualnej sytuacji na planszy będzie decydowała, jakie kroki powinien podjąć robot. Aby uprzyjemnić Ci pracę, przygotowaliśmy też graficzny podgląd sytuacji wewnątrz reaktora.

Zadanie nazywa się: **reactor**

Komendy dla robota wysyłasz do `https://hub.ag3nts.org/verify`:

klucz = 9e98b9d-d0ad-48c2-8f55-51feb2526833

```json
{
  "apikey": "tutaj-twoj-klucz",
  "task": "reactor",
  "answer": {
    "command": "start"
  }
}
```

### Mechanika zadania

- Plansza ma wymiary 7 na 5 pól.
- Robot porusza się zawsze po najniższej kondygnacji, czyli jego pozycja startowa to pierwsza kolumna i 5 wiersz.
- Miejsce instalacji modułu chłodzenia (Twój punkt docelowy) to 7 kolumna i 5 wiersz (dobrze widać to na podglądzie graficznym podlinkowanym wyżej).
- Każdy blok reaktora zajmuje dokładnie 2 pola i porusza się cyklicznie góra/dół. Gdy dojdzie do pozycji skrajnie wysokiej, zaczyna wracać na dół, a gdy osiągnie pozycję najniższą, wraca do góry.
- Bloki poruszają się tylko, gdy wydajesz polecenia. Oznacza to, że odczekanie np. 10 sekund nie zmieni niczego na planszy. Jeśli chcesz, aby stan planszy zmienił się bez poruszania robotem, wyślij komendę `wait`.

### Oznaczenia na mapie

- P — to pozycja startowa
- G — to pozycja do której masz doprowadzić robota
- B — to bloki reaktora
- . — to puste pola. Nic się na nich nie znajduje (to kropka)

### Jak powinna wyglądać implementacja Twojego algorytmu?

- Na początek zawsze wysyłasz polecenie `start`
- Rozglądasz się, jak wygląda plansza i podejmujesz decyzję, czy możesz wykonać krok do przodu
- Jeśli nie możesz wykonać kroku lub jest to zbyt niebezpieczne (np. zbliża się bloczek), to czekasz
- Jeśli czekanie nie wchodzi w grę (bo w kolumnie, w której stoisz, też zbliża się bloczek), to uciekasz w lewo
- Wykonujesz odpowiednie kroki za każdym razem podglądając mapę, tak długo, aż osiągniesz punkt docelowy
